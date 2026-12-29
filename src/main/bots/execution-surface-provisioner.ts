import type { MountPathValidationOptions } from '../bot-capabilities/mount-path-policy'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import {
  DEFAULT_LEASE_HEARTBEAT_TTL_MS,
  LEASE_SELECT_COLUMNS,
  SLA_TIER_DEADLINE_MS,
  toWatchdogLeaseRecord,
  type AcquireFencedResourceLeaseInput,
  type WatchdogLeaseRecord,
  type WatchdogLeaseState
} from './execution-surface-lease-record'
import {
  buildLeaseMountedResourcesJson,
  promoteQueuedSameSessionSurfaceLock,
  readMaxLeaseEpochForLock,
  resolveSameSessionQueuedSurfaceLock
} from './execution-surface-lock-handover'
import {
  assertTargetSessionNotFenced,
  cancelSameSessionWatchdogTimers,
  hasFrozenSameSessionLease
} from './execution-surface-session-fencing'
import { applyAuthChallengeLeaseResumeInTx } from './execution-surface-sla-refresh'
import {
  abortStagedWritableDir,
  commitStagedWritableDir,
  prepareStagedWritableDir,
  type CommitStagedWritableDirOptions
} from './execution-surface-staging'

export {
  abortStagedWritableDir,
  commitStagedWritableDir,
  prepareStagedWritableDir,
  type CommitStagedWritableDirOptions
} from './execution-surface-staging'
export {
  SLA_TIER_DEADLINE_MS,
  type AcquireFencedResourceLeaseInput,
  type WatchdogLeaseRecord,
  type WatchdogLeaseState
} from './execution-surface-lease-record'

export function getWatchdogLease(db: OrchestrationDb, askId: string): WatchdogLeaseRecord | null {
  const row = db.db
    .prepare(`SELECT ${LEASE_SELECT_COLUMNS} FROM cross_bot_watchdog_leases WHERE ask_id = ?`)
    .get(askId)
  return toWatchdogLeaseRecord(row)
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
      assertTargetSessionNotFenced(orchestrationDb, {
        askId: input.askId,
        targetBot: input.targetBot,
        targetChatId: input.targetChatId,
        orcaSessionId: input.orcaSessionId
      })
      const { queueLockOnSameSession } = lockKey
        ? resolveSameSessionQueuedSurfaceLock(orchestrationDb, {
            askId: input.askId,
            targetBot: input.targetBot,
            targetChatId: input.targetChatId,
            orcaSessionId: input.orcaSessionId,
            lockKey
          })
        : { queueLockOnSameSession: false }
      const persistedLockKey = queueLockOnSameSession ? null : lockKey
      const mountedResourcesJson = buildLeaseMountedResourcesJson(
        input.mountedResources,
        queueLockOnSameSession ? lockKey : null,
        input.slaOverrideMs
      )
      const nextEpoch = lockKey ? readMaxLeaseEpochForLock(orchestrationDb, lockKey) + 1 : 1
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
        mountedResourcesJson,
        persistedLockKey,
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

function runLeaseMutation<T>(
  orchestrationDb: OrchestrationDb,
  operation: string,
  work: () => T
): T {
  return runLifecycleWriteTransaction(orchestrationDb.db, operation, work)
}

export function deleteUncommittedWatchdogLease(
  orchestrationDb: OrchestrationDb,
  askId: string
): void {
  runLeaseMutation(orchestrationDb, 'delete_uncommitted_watchdog_lease', () => {
    const current = getWatchdogLease(orchestrationDb, askId)
    orchestrationDb.db.prepare('DELETE FROM cross_bot_watchdog_leases WHERE ask_id = ?').run(askId)
    if (current?.surfaceLockKey) {
      promoteQueuedSameSessionSurfaceLock(orchestrationDb, current)
    }
  })
}

type LeaseTransitionInput = {
  askId: string
  allowedFrom: readonly WatchdogLeaseState[]
  to: WatchdogLeaseState
  boundTurnId: string | null
  boundProcessIncarnation?: string | null
  now?: number
  ignoreInvalid?: boolean
}

function tryTransitionLeaseState(
  orchestrationDb: OrchestrationDb,
  input: LeaseTransitionInput
): WatchdogLeaseRecord | null {
  const now = input.now ?? Date.now()
  const db = orchestrationDb.db
  const updated = runLeaseMutation(orchestrationDb, 'transition_watchdog_lease', () => {
    const current = getWatchdogLease(orchestrationDb, input.askId)
    if (!current || !input.allowedFrom.includes(current.state)) {
      if (input.ignoreInvalid) {
        return null
      }
      throw new OrchestrationError(
        current ? 'invalid_lease_transition' : 'lease_not_found',
        current
          ? `Lease ${input.askId} cannot transition from ${current.state} to ${input.to}.`
          : `Watchdog lease ${input.askId} was not found.`
      )
    }
    if (
      input.ignoreInvalid &&
      input.to === 'escalated' &&
      hasFrozenSameSessionLease(orchestrationDb, current)
    ) {
      return null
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
    if (current.surfaceLockKey && input.to === 'resolved') {
      promoteQueuedSameSessionSurfaceLock(orchestrationDb, current, now)
    }
    return getWatchdogLease(orchestrationDb, input.askId)!
  })
  if (updated && (input.to === 'paused_auth_challenge' || input.to === 'escalated')) {
    cancelSameSessionWatchdogTimers(orchestrationDb, updated)
  }
  return updated
}

const transitionLeaseState = (
  orchestrationDb: OrchestrationDb,
  input: Omit<LeaseTransitionInput, 'ignoreInvalid'>
): WatchdogLeaseRecord => tryTransitionLeaseState(orchestrationDb, input)!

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
  input: {
    boundTurnId?: string | null
    boundProcessIncarnation?: string | null
    slaOverrideMs?: number
    now?: number
  } = {}
): WatchdogLeaseRecord =>
  runLeaseMutation(db, 'resume_watchdog_lease_auth_challenge', () =>
    applyAuthChallengeLeaseResumeInTx(db, askId, input, input.now ?? Date.now())
  )

export const escalateUnverifiableSla = (db: OrchestrationDb, askId: string, now = Date.now()) =>
  transitionLeaseState(db, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'escalated',
    boundTurnId: null,
    now
  })

export const escalateUnverifiableSlaIfActive = (
  db: OrchestrationDb,
  askId: string,
  now = Date.now()
): WatchdogLeaseRecord | null =>
  tryTransitionLeaseState(db, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'escalated',
    boundTurnId: null,
    now,
    ignoreInvalid: true
  })

export const resolveLease = (db: OrchestrationDb, askId: string, now = Date.now()) =>
  transitionLeaseState(db, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'resolved',
    boundTurnId: null,
    now
  })

/** Atomically resolves an active/nudged lease (and transfers any queued same-session lock); null if already settled. */
export function resolveLeaseIfActive(
  orchestrationDb: OrchestrationDb,
  askId: string,
  now = Date.now()
): WatchdogLeaseRecord | null {
  return tryTransitionLeaseState(orchestrationDb, {
    askId,
    allowedFrom: ['active', 'nudged'],
    to: 'resolved',
    boundTurnId: null,
    now,
    ignoreInvalid: true
  })
}

export class ExecutionSurfaceProvisioner {
  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly pathOptions: MountPathValidationOptions = {}
  ) {}

  acquireLease = (input: AcquireFencedResourceLeaseInput) =>
    acquireFencedResourceLease(this.orchestrationDb, input)

  prepareStaging = (writablePath: string, dispatchId: string) =>
    prepareStagedWritableDir({ ...this.pathOptions, writablePath, dispatchId })

  abortStaging = (writablePath: string, dispatchId: string) =>
    abortStagedWritableDir({ ...this.pathOptions, writablePath, dispatchId })

  commitStaging = (
    writablePath: string,
    dispatchId: string,
    options?: Pick<CommitStagedWritableDirOptions, 'moveFile'>
  ) => commitStagedWritableDir({ ...this.pathOptions, ...options, writablePath, dispatchId })

  pauseForAuthChallenge = (askId: string, now?: number) =>
    pauseForAuthChallenge(this.orchestrationDb, askId, now)

  resumeFromAuthChallenge = (
    askId: string,
    input?: {
      boundTurnId?: string | null
      boundProcessIncarnation?: string | null
      slaOverrideMs?: number
      now?: number
    }
  ) => resumeFromAuthChallenge(this.orchestrationDb, askId, input)

  escalateUnverifiableSla = (askId: string, now?: number) =>
    escalateUnverifiableSla(this.orchestrationDb, askId, now)

  resolveLease = (askId: string, now?: number) => resolveLease(this.orchestrationDb, askId, now)
}
