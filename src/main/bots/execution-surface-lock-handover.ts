import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import {
  parseQueuedSurfaceLockKey,
  QUEUED_SURFACE_LOCK_KEY_FIELD,
  stripQueuedSurfaceLockKey
} from './cross-bot-dispatch-surface-records'

type LeaseSessionRef = {
  orcaSessionId?: string | null
  targetChatId?: string | null
}

type ActiveSurfaceLockHolder = {
  askId: string
  targetBot: string
  targetChatId: string
  orcaSessionId: string | null
  state: string
}

/** Normalizes a lease's target chat identity for strict same-session lock handover matching. */
export function leaseSessionIdentity(lease: LeaseSessionRef): string | null {
  const sessionId = lease.orcaSessionId?.trim()
  if (sessionId) {
    return sessionId
  }
  const chatId = lease.targetChatId?.trim()
  if (!chatId) {
    return null
  }
  return chatId.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? chatId.slice(ORCA_SESSION_ADDRESS_PREFIX.length).trim() || null
    : chatId
}

function readRowObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  return Object.fromEntries(Object.entries(raw))
}

function findActiveSurfaceLockHolder(
  db: OrchestrationDb,
  lockKey: string
): ActiveSurfaceLockHolder | null {
  const row = readRowObject(
    db.db
      .prepare(
        `SELECT ask_id, target_bot, target_chat_id, orca_session_id, state
         FROM cross_bot_watchdog_leases
         WHERE surface_lock_key = ?
           AND state IN ('active', 'nudged', 'paused_auth_challenge', 'escalated')
         ORDER BY
           CASE state
             WHEN 'paused_auth_challenge' THEN 0
             WHEN 'escalated' THEN 1
             ELSE 2
           END ASC,
           updated_at DESC
         LIMIT 1`
      )
      .get(lockKey)
  )
  if (!row || typeof row.ask_id !== 'string' || typeof row.target_bot !== 'string') {
    return null
  }
  return {
    askId: row.ask_id,
    targetBot: row.target_bot,
    targetChatId: typeof row.target_chat_id === 'string' ? row.target_chat_id : '',
    orcaSessionId: typeof row.orca_session_id === 'string' ? row.orca_session_id : null,
    state: typeof row.state === 'string' ? row.state : 'active'
  }
}

/**
 * Checks whether an active `surface_lock_key` holder allows queueing a follow-up lease on the
 * exact same target bot and target session. Blocks cross-session, cross-bot, 2FA-frozen
 * (`paused_auth_challenge`), and unverifiable escalated (`escalated`) conflicts fail-closed with
 * `surface_lock_conflict`.
 */
export function resolveSameSessionQueuedSurfaceLock(
  db: OrchestrationDb,
  input: {
    askId: string
    targetBot: string
    targetChatId: string
    orcaSessionId?: string | null
    lockKey: string
  }
): { queueLockOnSameSession: boolean } {
  const holder = findActiveSurfaceLockHolder(db, input.lockKey)
  if (!holder || holder.askId === input.askId) {
    return { queueLockOnSameSession: false }
  }
  if (holder.state === 'paused_auth_challenge' || holder.state === 'escalated') {
    throw new OrchestrationError(
      'surface_lock_conflict',
      holder.state === 'paused_auth_challenge'
        ? `Exclusive surface lock "${input.lockKey}" is already held and frozen by an active auth challenge.`
        : `Exclusive surface lock "${input.lockKey}" is frozen by an unverifiable escalated dispatch.`
    )
  }
  const holderIdentity = leaseSessionIdentity(holder)
  const inputIdentity = leaseSessionIdentity(input)
  if (
    holder.targetBot === input.targetBot &&
    holderIdentity !== null &&
    holderIdentity === inputIdentity
  ) {
    return { queueLockOnSameSession: true }
  }
  throw new OrchestrationError(
    'surface_lock_conflict',
    `Exclusive surface lock "${input.lockKey}" is already held by an active or paused dispatch.`
  )
}

/** Serializes mounted resources while stamping or stripping internal queued lock ownership. */
export function buildLeaseMountedResourcesJson(
  mountedResources: Record<string, unknown> | undefined,
  queuedSurfaceLockKey: string | null
): string {
  const cleaned = Object.fromEntries(
    Object.entries(mountedResources ?? {}).filter(([key]) => key !== QUEUED_SURFACE_LOCK_KEY_FIELD)
  )
  if (queuedSurfaceLockKey) {
    cleaned[QUEUED_SURFACE_LOCK_KEY_FIELD] = queuedSurfaceLockKey
  }
  return JSON.stringify(cleaned)
}

/** Reads the highest observed lease_epoch across active, historical, and same-session queued rows. */
export function readMaxLeaseEpochForLock(db: OrchestrationDb, lockKey: string): number {
  const row = readRowObject(
    db.db
      .prepare(
        `SELECT MAX(lease_epoch) AS max_epoch
         FROM cross_bot_watchdog_leases
         WHERE surface_lock_key = ?
            OR (surface_lock_key IS NULL
                AND json_valid(mounted_resources_json)
                AND json_extract(mounted_resources_json, '$.queuedSurfaceLockKey') = ?)`
      )
      .get(lockKey, lockKey)
  )
  return typeof row?.max_epoch === 'number' ? row.max_epoch : 0
}

/**
 * Atomically hands off `released.surfaceLockKey` inside the caller's write transaction to the
 * earliest queued active/nudged lease on the exact same bot and session, preventing any gap where
 * a third session could steal the exclusive resource.
 */
export function promoteQueuedSameSessionSurfaceLock(
  db: OrchestrationDb,
  released: {
    askId: string
    targetBot: string
    targetChatId: string
    orcaSessionId: string | null
    surfaceLockKey: string | null
  },
  now = Date.now()
): string | null {
  const lockKey = released.surfaceLockKey
  if (!lockKey) {
    return null
  }
  const releasedIdentity = leaseSessionIdentity(released)
  if (!releasedIdentity) {
    return null
  }
  const rows = db.db
    .prepare(
      `SELECT ask_id, orca_session_id, target_chat_id, mounted_resources_json
       FROM cross_bot_watchdog_leases
       WHERE target_bot = ?
         AND state IN ('active', 'nudged')
         AND surface_lock_key IS NULL
         AND ask_id != ?
       ORDER BY updated_at ASC, rowid ASC`
    )
    .all(released.targetBot, released.askId)

  for (const raw of rows) {
    const row = readRowObject(raw)
    if (!row || typeof row.ask_id !== 'string' || typeof row.mounted_resources_json !== 'string') {
      continue
    }
    const candidateIdentity = leaseSessionIdentity({
      orcaSessionId: typeof row.orca_session_id === 'string' ? row.orca_session_id : null,
      targetChatId: typeof row.target_chat_id === 'string' ? row.target_chat_id : null
    })
    if (candidateIdentity !== releasedIdentity) {
      continue
    }
    if (parseQueuedSurfaceLockKey(row.mounted_resources_json) !== lockKey) {
      continue
    }
    const cleanedJson = stripQueuedSurfaceLockKey(row.mounted_resources_json)
    const nextEpoch = readMaxLeaseEpochForLock(db, lockKey) + 1
    db.db
      .prepare(
        `UPDATE cross_bot_watchdog_leases
         SET surface_lock_key = ?, mounted_resources_json = ?, lease_epoch = ?, updated_at = ?
         WHERE ask_id = ?`
      )
      .run(lockKey, cleanedJson, nextEpoch, now, row.ask_id)
    return row.ask_id
  }
  return null
}

export type CascadedQueuedLeaseRef = {
  askId: string
  dispatchId: string | null
  mountedResourcesJson: string
}

/**
 * Cascades unlocked queued active/nudged leases on the same bot and session to an abnormal
 * terminal fenced state (`expired` or `interrupted`) inside the caller's write transaction so no
 * deadlocked queued lease remains active or blocks safe cross-session redispatch.
 */
export function cascadeQueuedSameSessionLeasesToTerminalState(
  db: OrchestrationDb,
  source: {
    askId: string
    targetBot: string
    targetChatId: string
    orcaSessionId: string | null
  },
  targetState: 'expired' | 'interrupted',
  now: number
): CascadedQueuedLeaseRef[] {
  const sourceIdentity = leaseSessionIdentity(source)
  if (!sourceIdentity) {
    return []
  }
  const rows = db.db
    .prepare(
      `SELECT ask_id, dispatch_id, orca_session_id, target_chat_id, mounted_resources_json
       FROM cross_bot_watchdog_leases
       WHERE target_bot = ?
         AND state IN ('active', 'nudged')
         AND surface_lock_key IS NULL
         AND ask_id != ?
       ORDER BY updated_at ASC, rowid ASC`
    )
    .all(source.targetBot, source.askId)

  const updateStmt = db.db.prepare(
    `UPDATE cross_bot_watchdog_leases
     SET state = ?, bound_turn_id = NULL, lease_epoch = lease_epoch + 1, updated_at = ?
     WHERE ask_id = ? AND state IN ('active', 'nudged') AND surface_lock_key IS NULL`
  )
  const cascaded: CascadedQueuedLeaseRef[] = []
  for (const raw of rows) {
    const row = readRowObject(raw)
    if (!row || typeof row.ask_id !== 'string') {
      continue
    }
    const candidateIdentity = leaseSessionIdentity({
      orcaSessionId: typeof row.orca_session_id === 'string' ? row.orca_session_id : null,
      targetChatId: typeof row.target_chat_id === 'string' ? row.target_chat_id : null
    })
    if (candidateIdentity !== sourceIdentity) {
      continue
    }
    const res = updateStmt.run(targetState, now, row.ask_id)
    if (Number(res.changes) > 0) {
      cascaded.push({
        askId: row.ask_id,
        dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null,
        mountedResourcesJson:
          typeof row.mounted_resources_json === 'string' ? row.mounted_resources_json : '{}'
      })
    }
  }
  return cascaded
}
