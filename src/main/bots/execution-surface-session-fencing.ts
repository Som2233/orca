// Session-level Priority-0 fencing checks and same-session watchdog timer coordination.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { cancelRuntimeWatchdogLease } from '../runtime/orchestration/workers/turn-stops/harness-rpc-activity-registry'
import {
  LEASE_SELECT_COLUMNS,
  leaseSessionIdentity,
  toWatchdogLeaseRecord,
  type WatchdogLeaseRecord
} from './execution-surface-lease-record'

export type SessionFencingLeaseState =
  | 'paused_auth_challenge'
  | 'escalated'
  | 'expired'
  | 'interrupted'

export type SameSessionLeaseRef = {
  askId?: string | null
  targetBot: string
  targetChatId?: string | null
  orcaSessionId?: string | null
}

function readRowObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  return Object.fromEntries(Object.entries(raw))
}

/** Lists all active/nudged leases targeting the exact same bot and normalized session identity. */
export function listSameSessionActiveWatchdogLeases(
  db: OrchestrationDb,
  source: SameSessionLeaseRef,
  options?: { excludeAskId?: string | null }
): WatchdogLeaseRecord[] {
  const sourceIdentity = leaseSessionIdentity(source)
  if (!sourceIdentity) {
    return []
  }
  const rows = db.db
    .prepare(
      `SELECT ${LEASE_SELECT_COLUMNS}
       FROM cross_bot_watchdog_leases
       WHERE target_bot = ? AND state IN ('active', 'nudged')
       ORDER BY updated_at ASC, rowid ASC`
    )
    .all(source.targetBot)

  const excludeAskId = options?.excludeAskId ?? null
  const matches: WatchdogLeaseRecord[] = []
  for (const raw of rows) {
    const record = toWatchdogLeaseRecord(raw)
    if (!record || (excludeAskId && record.askId === excludeAskId)) {
      continue
    }
    if (leaseSessionIdentity(record) === sourceIdentity) {
      matches.push(record)
    }
  }
  return matches
}

function querySessionFencingRows(
  db: OrchestrationDb,
  targetBot: string,
  frozenOnly: boolean
): unknown[] {
  const sql = frozenOnly
    ? `SELECT ask_id, state, target_chat_id, orca_session_id
       FROM cross_bot_watchdog_leases
       WHERE target_bot = ? AND state IN ('paused_auth_challenge', 'escalated')
       ORDER BY
         CASE state WHEN 'paused_auth_challenge' THEN 0 ELSE 1 END ASC,
         updated_at DESC, rowid DESC`
    : `SELECT ask_id, state, target_chat_id, orca_session_id
       FROM cross_bot_watchdog_leases
       WHERE target_bot = ? AND state IN ('paused_auth_challenge', 'escalated', 'expired', 'interrupted')
       ORDER BY
         CASE state
           WHEN 'paused_auth_challenge' THEN 0
           WHEN 'escalated' THEN 1
           WHEN 'expired' THEN 2
           ELSE 3
         END ASC,
         updated_at DESC, rowid DESC`
  return db.db.prepare(sql).all(targetBot)
}

function parseFencingLeaseState(value: unknown): SessionFencingLeaseState | null {
  switch (value) {
    case 'paused_auth_challenge':
    case 'escalated':
    case 'expired':
    case 'interrupted':
      return value
    default:
      return null
  }
}

/** Finds any Priority-0 fencing/frozen lease matching `(targetBot, leaseSessionIdentity)`. */
export function findSessionFencingLease(
  db: OrchestrationDb,
  target: SameSessionLeaseRef & { excludeAskId?: string | null },
  mode: 'frozen' | 'fenced'
): { askId: string; state: SessionFencingLeaseState } | null {
  const targetIdentity = leaseSessionIdentity(target)
  if (!targetIdentity) {
    return null
  }
  const rows = querySessionFencingRows(db, target.targetBot, mode === 'frozen')
  for (const raw of rows) {
    const row = readRowObject(raw)
    if (!row || typeof row.ask_id !== 'string') {
      continue
    }
    const state = parseFencingLeaseState(row.state)
    if (!state) {
      continue
    }
    if (target.excludeAskId && row.ask_id === target.excludeAskId) {
      continue
    }
    const candidateIdentity = leaseSessionIdentity({
      orcaSessionId: typeof row.orca_session_id === 'string' ? row.orca_session_id : null,
      targetChatId: typeof row.target_chat_id === 'string' ? row.target_chat_id : null
    })
    if (candidateIdentity === targetIdentity) {
      return { askId: row.ask_id, state }
    }
  }
  return null
}

/** True when any lease on the same `(targetBot, leaseSessionIdentity)` is frozen (`paused_auth_challenge`/`escalated`). */
export function hasFrozenSameSessionLease(
  db: OrchestrationDb,
  lease: SameSessionLeaseRef
): boolean {
  return findSessionFencingLease(db, lease, 'frozen') !== null
}

function formatFencedSessionRefusalMessage(fenced: {
  askId: string
  state: SessionFencingLeaseState
}): string {
  switch (fenced.state) {
    case 'paused_auth_challenge':
      return `Target delegated session is fenced by a paused auth challenge lease (${fenced.askId}); wait for approval and resume, or start a fresh delegated chat with --chat new.`
    case 'escalated':
      return `Target delegated session is fenced by an unverifiable escalated lease (${fenced.askId}); resolve the escalated session or start a fresh delegated chat with --chat new.`
    case 'expired':
      return `Target delegated session is fenced by an expired lease (${fenced.askId}) and cannot accept follow-ups; start a fresh delegated chat with --chat new.`
    case 'interrupted':
      return `Target delegated session is fenced by an interrupted lease (${fenced.askId}) and cannot accept follow-ups; start a fresh delegated chat with --chat new.`
  }
}

/** Fail-closed admission guard blocking follow-up leases into any Priority-0 fenced session. */
export function assertTargetSessionNotFenced(
  db: OrchestrationDb,
  input: {
    askId: string
    targetBot: string
    targetChatId: string
    orcaSessionId?: string | null
  }
): void {
  const fenced = findSessionFencingLease(
    db,
    {
      targetBot: input.targetBot,
      targetChatId: input.targetChatId,
      orcaSessionId: input.orcaSessionId,
      excludeAskId: input.askId
    },
    'fenced'
  )
  if (fenced) {
    throw new OrchestrationError('surface_lock_conflict', formatFencedSessionRefusalMessage(fenced))
  }
}

/** Cancels local and runtime SLA timers for `source.askId` and all queued same-session active/nudged leases. */
export function cancelSameSessionWatchdogTimers(
  db: OrchestrationDb,
  source: SameSessionLeaseRef,
  cancelLocalTimer?: (askId: string) => boolean
): string[] {
  const cancelled: string[] = []
  const seen = new Set<string>()
  const cancelOne = (askId: string): void => {
    if (seen.has(askId)) {
      return
    }
    seen.add(askId)
    const local = cancelLocalTimer?.(askId) ?? false
    const runtime = cancelRuntimeWatchdogLease(db, askId)
    if (local || runtime) {
      cancelled.push(askId)
    }
  }
  if (source.askId) {
    cancelOne(source.askId)
  }
  for (const queued of listSameSessionActiveWatchdogLeases(db, source, {
    excludeAskId: source.askId
  })) {
    cancelOne(queued.askId)
  }
  return cancelled
}
