import type { BotCapabilitySlaTier } from '#shared/bot-capabilities/bot-capabilities-types'
import type { MountPathValidationOptions } from '../bot-capabilities/mount-path-policy'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { TaskPrimarySurfaceKind } from '../runtime/orchestration/db/orchestration-records'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { commitStagedWritableDir, prepareStagedWritableDir } from './execution-surface-staging'

export { commitStagedWritableDir, prepareStagedWritableDir } from './execution-surface-staging'

const DEFAULT_LEASE_HEARTBEAT_TTL_MS = 3 * 60 * 1000

export const SLA_TIER_DEADLINE_MS: Readonly<Record<BotCapabilitySlaTier, number>> = {
  light: 5 * 60 * 1000,
  routine_ops: 10 * 60 * 1000,
  deep_work: 20 * 60 * 1000,
  heavy_batch: 45 * 60 * 1000
}

export type WatchdogLeaseState =
  | 'active'
  | 'nudged'
  | 'paused_auth_challenge'
  | 'interrupted'
  | 'escalated'
  | 'resolved'
  | 'expired'

export type WatchdogLeaseRecord = {
  askId: string
  dispatchId: string | null
  targetBot: string
  targetChatId: string
  paneKey: string | null
  orcaSessionId: string | null
  boundProcessIncarnation: string | null
  boundTurnId: string | null
  primarySurfaceKind: TaskPrimarySurfaceKind
  mountedResourcesJson: string
  surfaceLockKey: string | null
  leaseEpoch: number
  taintedExternal: boolean
  slaTier: BotCapabilitySlaTier
  slaDeadlineAt: number
  heartbeatAt: number
  expiresAt: number
  state: WatchdogLeaseState
  lastFailureDiffFingerprint: string | null
  updatedAt: number
}

type WatchdogLeaseDbRow = Record<string, string | number | null>

const LEASE_SELECT = `ask_id, dispatch_id, target_bot, target_chat_id, pane_key, orca_session_id,
  bound_process_incarnation, bound_turn_id, primary_surface_kind, mounted_resources_json,
  surface_lock_key, lease_epoch, tainted_external, sla_tier, sla_deadline_at, heartbeat_at,
  expires_at, state, last_failure_diff_fingerprint, updated_at`

function toLeaseRecord(row: WatchdogLeaseDbRow): WatchdogLeaseRecord {
  return {
    askId: String(row.ask_id),
    dispatchId: (row.dispatch_id as string | null) ?? null,
    targetBot: String(row.target_bot),
    targetChatId: String(row.target_chat_id),
    paneKey: (row.pane_key as string | null) ?? null,
    orcaSessionId: (row.orca_session_id as string | null) ?? null,
    boundProcessIncarnation: (row.bound_process_incarnation as string | null) ?? null,
    boundTurnId: (row.bound_turn_id as string | null) ?? null,
    primarySurfaceKind: row.primary_surface_kind as TaskPrimarySurfaceKind,
    mountedResourcesJson: String(row.mounted_resources_json),
    surfaceLockKey: (row.surface_lock_key as string | null) ?? null,
    leaseEpoch: Number(row.lease_epoch),
    taintedExternal: Number(row.tainted_external) === 1,
    slaTier: row.sla_tier as BotCapabilitySlaTier,
    slaDeadlineAt: Number(row.sla_deadline_at),
    heartbeatAt: Number(row.heartbeat_at),
    expiresAt: Number(row.expires_at),
    state: row.state as WatchdogLeaseState,
    lastFailureDiffFingerprint: (row.last_failure_diff_fingerprint as string | null) ?? null,
    updatedAt: Number(row.updated_at)
  }
}

export type AcquireFencedResourceLeaseInput = {
  askId: string
  dispatchId?: string | null
  targetBot: string
  targetChatId: string
  paneKey?: string | null
  orcaSessionId?: string | null
  boundProcessIncarnation?: string | null
  boundTurnId?: string | null
  primarySurfaceKind: TaskPrimarySurfaceKind
  mountedResources?: Record<string, unknown>
  exclusiveResources?: readonly string[]
  surfaceLockKey?: string | null
  taintedExternal?: boolean
  slaTier: BotCapabilitySlaTier
  slaOverrideMs?: number
  leaseTtlMs?: number
  now?: number
}

export function getWatchdogLease(db: OrchestrationDb, askId: string): WatchdogLeaseRecord | null {
  const row = db.db
    .prepare(`SELECT ${LEASE_SELECT} FROM cross_bot_watchdog_leases WHERE ask_id = ?`)
    .get(askId) as WatchdogLeaseDbRow | undefined
  return row ? toLeaseRecord(row) : null
}

/** Acquires a fenced lease enforcing at most 1 exclusive surface_lock_key per dispatch. */
export function acquireFencedResourceLease(
  orchestrationDb: OrchestrationDb,
  input: AcquireFencedResourceLeaseInput
): WatchdogLeaseRecord {
  if (input.exclusiveResources && input.exclusiveResources.length > 1) {
    throw new OrchestrationError(
      'multiple_exclusive_resources',
      'A single dispatch may lease at most one exclusive surface_lock_key.'
    )
  }
  const lockKey = input.surfaceLockKey ?? input.exclusiveResources?.[0] ?? null
  const now = input.now ?? Date.now()
  const slaDeadlineAt = now + (input.slaOverrideMs ?? SLA_TIER_DEADLINE_MS[input.slaTier])
  const expiresAt = now + (input.leaseTtlMs ?? DEFAULT_LEASE_HEARTBEAT_TTL_MS)
  const db = orchestrationDb.db
  try {
    return runLifecycleWriteTransaction(db, 'acquire_fenced_resource_lease', () => {
      const prior = lockKey
        ? (db
            .prepare(
              'SELECT MAX(lease_epoch) AS max_epoch FROM cross_bot_watchdog_leases WHERE surface_lock_key = ?'
            )
            .get(lockKey) as { max_epoch: number | null } | undefined)
        : undefined
      const nextEpoch = prior && typeof prior.max_epoch === 'number' ? prior.max_epoch + 1 : 1
      db.prepare(
        `INSERT INTO cross_bot_watchdog_leases (
           ask_id, dispatch_id, target_bot, target_chat_id, pane_key, orca_session_id,
           bound_process_incarnation, bound_turn_id, primary_surface_kind,
           mounted_resources_json, surface_lock_key, lease_epoch, tainted_external,
           sla_tier, sla_deadline_at, heartbeat_at, expires_at, state, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      ).run(
        input.askId,
        input.dispatchId ?? null,
        input.targetBot,
        input.targetChatId,
        input.paneKey ?? null,
        input.orcaSessionId ?? null,
        input.boundProcessIncarnation ?? null,
        input.boundTurnId ?? null,
        input.primarySurfaceKind,
        JSON.stringify(input.mountedResources ?? {}),
        lockKey,
        nextEpoch,
        input.taintedExternal ? 1 : 0,
        input.slaTier,
        slaDeadlineAt,
        now,
        expiresAt,
        now
      )
      return getWatchdogLease(orchestrationDb, input.askId)!
    })
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new OrchestrationError(
        'surface_lock_conflict',
        `Exclusive surface lock "${lockKey}" is already held by an active or paused dispatch.`
      )
    }
    throw error
  }
}

function transitionLeaseState(
  orchestrationDb: OrchestrationDb,
  input: {
    askId: string
    allowedFrom: readonly WatchdogLeaseState[]
    to: WatchdogLeaseState
    boundTurnId: string | null
    boundProcessIncarnation?: string | null
    now?: number
  }
): WatchdogLeaseRecord {
  const now = input.now ?? Date.now()
  const db = orchestrationDb.db
  return runLifecycleWriteTransaction(db, 'transition_watchdog_lease', () => {
    const current = getWatchdogLease(orchestrationDb, input.askId)
    if (!current) {
      throw new OrchestrationError(
        'lease_not_found',
        `Watchdog lease ${input.askId} was not found.`
      )
    }
    if (!input.allowedFrom.includes(current.state)) {
      throw new OrchestrationError(
        'invalid_lease_transition',
        `Lease ${input.askId} cannot transition from ${current.state} to ${input.to}.`
      )
    }
    const nextIncarnation =
      input.boundProcessIncarnation !== undefined
        ? input.boundProcessIncarnation
        : current.boundProcessIncarnation
    db.prepare(
      `UPDATE cross_bot_watchdog_leases
       SET state = ?, bound_turn_id = ?, bound_process_incarnation = ?,
           lease_epoch = lease_epoch + 1, heartbeat_at = ?, updated_at = ?
       WHERE ask_id = ?`
    ).run(input.to, input.boundTurnId, nextIncarnation, now, now, input.askId)
    return getWatchdogLease(orchestrationDb, input.askId)!
  })
}

export const pauseForAuthChallenge = (db: OrchestrationDb, askId: string, now = Date.now()) =>
  transitionLeaseState(db, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'paused_auth_challenge',
    boundTurnId: null,
    now
  })

export const resumeFromAuthChallenge = (
  db: OrchestrationDb,
  askId: string,
  input: { boundTurnId?: string | null; boundProcessIncarnation?: string | null; now?: number } = {}
) =>
  transitionLeaseState(db, {
    askId,
    allowedFrom: ['paused_auth_challenge'],
    to: 'active',
    boundTurnId: input.boundTurnId ?? null,
    boundProcessIncarnation: input.boundProcessIncarnation,
    now: input.now
  })

export const escalateUnverifiableSla = (db: OrchestrationDb, askId: string, now = Date.now()) =>
  transitionLeaseState(db, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'escalated',
    boundTurnId: null,
    now
  })

export const resolveLease = (db: OrchestrationDb, askId: string, now = Date.now()) =>
  transitionLeaseState(db, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'resolved',
    boundTurnId: null,
    now
  })

export class ExecutionSurfaceProvisioner {
  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly pathOptions: MountPathValidationOptions = {}
  ) {}

  acquireLease = (input: AcquireFencedResourceLeaseInput) =>
    acquireFencedResourceLease(this.orchestrationDb, input)

  prepareStaging = (writablePath: string, dispatchId: string) =>
    prepareStagedWritableDir({ ...this.pathOptions, writablePath, dispatchId })

  commitStaging = (writablePath: string, dispatchId: string) =>
    commitStagedWritableDir({ ...this.pathOptions, writablePath, dispatchId })

  pauseForAuthChallenge = (askId: string, now?: number) =>
    pauseForAuthChallenge(this.orchestrationDb, askId, now)

  resumeFromAuthChallenge = (
    askId: string,
    input?: { boundTurnId?: string | null; boundProcessIncarnation?: string | null; now?: number }
  ) => resumeFromAuthChallenge(this.orchestrationDb, askId, input)

  escalateUnverifiableSla = (askId: string, now?: number) =>
    escalateUnverifiableSla(this.orchestrationDb, askId, now)

  resolveLease = (askId: string, now?: number) => resolveLease(this.orchestrationDb, askId, now)
}
