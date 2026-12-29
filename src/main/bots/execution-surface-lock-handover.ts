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
           AND state IN ('active', 'nudged', 'paused_auth_challenge')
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
 * exact same target bot and target session. Blocks cross-session, cross-bot, and 2FA-frozen
 * (`paused_auth_challenge`) conflicts fail-closed with `surface_lock_conflict`.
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
  if (holder.state === 'paused_auth_challenge') {
    throw new OrchestrationError(
      'surface_lock_conflict',
      `Exclusive surface lock "${input.lockKey}" is already held and frozen by an active auth challenge.`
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
  }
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
    db.db
      .prepare(
        `UPDATE cross_bot_watchdog_leases
         SET surface_lock_key = ?, mounted_resources_json = ?
         WHERE ask_id = ?`
      )
      .run(lockKey, cleanedJson, row.ask_id)
    return row.ask_id
  }
  return null
}
