import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

const EXTERNAL_QUOTED_FENCE_PATTERN = /^<{3,}\r?\n[\s\S]*?\r?\n>{3,}$/m
const EXTERNAL_TAINT_TTL_MS = 24 * 60 * 60 * 1000

/** True when text contains Orca's `<<< ... >>>` external quoted-content fence. */
export function containsExternalQuotedFence(text: string | null | undefined): boolean {
  return (
    typeof text === 'string' && text.includes('<<<') && EXTERNAL_QUOTED_FENCE_PATTERN.test(text)
  )
}

/** True when an admitted chat message carries external connector origin or `<<< >>>` quoted content. */
export function isExternalOriginAdmittedMessage(body: AgentJournalMessageItem): boolean {
  if (
    body.origin === 'connector' ||
    body.connectorDelivery !== undefined ||
    body.connectorConversation !== undefined ||
    body.connectorClaim !== undefined
  ) {
    return true
  }
  if (body.origin === 'automation-run' && Boolean(body.memorySource)) {
    return true
  }
  if (Array.isArray(body.quoted) && body.quoted.length > 0) {
    return true
  }
  for (const block of body.blocks) {
    if (block.type === 'text' && containsExternalQuotedFence(block.text)) {
      return true
    }
  }
  return false
}

function bareSessionId(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? trimmed.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : trimmed
}

/**
 * Stamps `tainted_external = 1` on active `cross_bot_watchdog_leases` for `orcaSessionId`,
 * creating a live session taint lease row if none exists yet.
 */
export function stampSessionTaintedExternal(
  db: OrchestrationDb,
  input: {
    orcaSessionId: string
    targetBotId?: string | null
    targetChatId?: string | null
    now?: number
  }
): void {
  const sessionId = bareSessionId(input.orcaSessionId)
  if (!sessionId) {
    return
  }
  const now = input.now ?? Date.now()
  const prefixed = `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
  const targetChatId = input.targetChatId?.trim() || sessionId
  const updated = db.db
    .prepare(
      `UPDATE cross_bot_watchdog_leases
       SET tainted_external = 1, updated_at = ?
       WHERE (orca_session_id = ? OR target_chat_id = ? OR target_chat_id = ?)
         AND state IN ('active', 'nudged', 'paused_auth_challenge')`
    )
    .run(now, sessionId, sessionId, prefixed)

  if (updated.changes > 0) {
    return
  }

  const askId = `external-turn:${sessionId}`
  const deadline = now + EXTERNAL_TAINT_TTL_MS
  db.db
    .prepare(
      `INSERT INTO cross_bot_watchdog_leases (
         ask_id, dispatch_id, target_bot, target_chat_id, pane_key, orca_session_id,
         bound_process_incarnation, bound_turn_id, primary_surface_kind,
         mounted_resources_json, surface_lock_key, lease_epoch, tainted_external,
         sla_tier, sla_deadline_at, heartbeat_at, expires_at, nudge_count,
         consecutive_same_cmd_failures, tool_steps_since_progress,
         last_failure_diff_fingerprint, state, updated_at
       ) VALUES (?, NULL, ?, ?, NULL, ?, NULL, NULL, 'chat_only', '{}', NULL, 1, 1, 'routine_ops', ?, ?, ?, 0, 0, 0, NULL, 'active', ?)
       ON CONFLICT(ask_id) DO UPDATE SET
         tainted_external = 1,
         orca_session_id = excluded.orca_session_id,
         target_chat_id = excluded.target_chat_id,
         heartbeat_at = excluded.heartbeat_at,
         expires_at = excluded.expires_at,
         state = 'active',
         updated_at = excluded.updated_at`
    )
    .run(
      askId,
      input.targetBotId?.trim() || 'external-session',
      targetChatId,
      sessionId,
      deadline,
      now,
      deadline,
      now
    )
}

/** Stamps `tainted_external = 1` in SQLite when an admitted turn carries external-origin or `<<< >>>` content. */
export function stampExternalOriginMessageTaint(
  db: OrchestrationDb,
  message: Pick<AdmittedMessage, 'sessionId' | 'body'>,
  targetBotId?: string | null,
  now?: number
): boolean {
  if (!isExternalOriginAdmittedMessage(message.body)) {
    return false
  }
  stampSessionTaintedExternal(db, {
    orcaSessionId: message.sessionId,
    targetBotId,
    targetChatId: message.sessionId,
    now
  })
  return true
}

/** Best-effort wrapper for host admission hooks where orchestration DB may be unopened in lightweight harnesses. */
export function tryStampExternalOriginMessageTaint(
  readDb: () => OrchestrationDb,
  message: Pick<AdmittedMessage, 'sessionId' | 'body'>,
  targetBotId?: string | null
): void {
  try {
    stampExternalOriginMessageTaint(readDb(), message, targetBotId)
  } catch {
    // Ignore unopened orchestration DB in isolated host harnesses.
  }
}
