// SQLite persistence helpers for outbox_send_intents and channel anchor checks (SRC-24).
import type { OutboxGateStatus, OutboxSendIntent } from '#shared/attention/outbox-gate-types'
import { BOT_TEXT_LEFT_OUT, redactBotText } from '#shared/bots/bot-text-scan'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

export const LEGACY_SECRET_SENTINEL = '[redacted: secret policy violation]'

/** Removes redaction placeholder lines and collapses blank lines to yield clean resubmittable text. */
export function stripRedactedOutboxLines(text: string): string {
  const redacted = redactBotText(text).text
  const kept = redacted
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => {
      const trimmed = line.trim()
      return trimmed !== BOT_TEXT_LEFT_OUT && trimmed !== LEGACY_SECRET_SENTINEL
    })
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function isTargetChannelAnchored(
  db: OrchestrationDb,
  targetChannelAnchor: string,
  extraAnchors?: ReadonlySet<string>
): boolean {
  if (extraAnchors?.has(targetChannelAnchor)) {
    return true
  }
  const sep = targetChannelAnchor.indexOf(':')
  if (sep > 0) {
    const anchorType = targetChannelAnchor.slice(0, sep)
    const anchorKey = targetChannelAnchor.slice(sep + 1)
    const bound = db.db
      .prepare(
        `SELECT 1 FROM scope_anchor_bindings
         WHERE anchor_type = ? AND anchor_key = ? AND status = 'active' LIMIT 1`
      )
      .get(anchorType, anchorKey)
    if (bound) {
      return true
    }
  }
  const byKey = db.db
    .prepare(
      `SELECT 1 FROM scope_anchor_bindings
       WHERE anchor_key = ? AND status = 'active' LIMIT 1`
    )
    .get(targetChannelAnchor)
  return Boolean(byKey)
}

function parseOutboxIntentRow(raw: unknown): OutboxSendIntent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const row = Object.fromEntries(Object.entries(raw))
  const severity =
    row.severity === 'L0' || row.severity === 'L1' || row.severity === 'L2' ? row.severity : 'L2'
  const status = String(row.gate_status ?? 'queued')
  const gateStatus: OutboxGateStatus =
    status === 'queued' ||
    status === 'pending_confirm' ||
    status === 'suppressed_l0' ||
    status === 'coalesced_l1' ||
    status === 'delivered' ||
    status === 'rejected_policy'
      ? status
      : 'queued'
  const intentId = String(row.intent_id ?? '')
  if (!intentId) {
    return null
  }
  return {
    intentId,
    proposerSessionId: String(row.proposer_session_id ?? ''),
    targetChannelAnchor: String(row.target_channel_anchor ?? ''),
    severity,
    renderedBody: String(row.rendered_body ?? ''),
    taintedExternal: Number(row.tainted_external ?? 0) === 1,
    m3GrantToken: typeof row.m3_grant_token === 'string' ? row.m3_grant_token : null,
    gateStatus,
    createdAt: Number(row.created_at ?? 0),
    deliveredAt: typeof row.delivered_at === 'number' ? row.delivered_at : null
  }
}

export function getOutboxIntentById(
  db: OrchestrationDb,
  intentId: string
): OutboxSendIntent | null {
  const raw = db.db
    .prepare(
      `SELECT intent_id, proposer_session_id, target_channel_anchor, severity,
              rendered_body, tainted_external, m3_grant_token, gate_status,
              created_at, delivered_at
       FROM outbox_send_intents
       WHERE intent_id = ?`
    )
    .get(intentId)
  return parseOutboxIntentRow(raw)
}

export function persistOutboxIntent(db: OrchestrationDb, intent: OutboxSendIntent): void {
  runLifecycleWriteTransaction(db.db, 'insert_outbox_send_intent', () => {
    db.db
      .prepare(
        `INSERT INTO outbox_send_intents (
           intent_id, proposer_session_id, target_channel_anchor, severity,
           rendered_body, tainted_external, m3_grant_token, gate_status,
           created_at, delivered_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        intent.intentId,
        intent.proposerSessionId,
        intent.targetChannelAnchor,
        intent.severity,
        intent.renderedBody,
        intent.taintedExternal ? 1 : 0,
        intent.m3GrantToken ?? null,
        intent.gateStatus,
        intent.createdAt,
        intent.deliveredAt ?? null
      )
  })
}

export function updateOutboxIntentStatus(
  db: OrchestrationDb,
  intentId: string,
  gateStatus: OutboxGateStatus,
  deliveredAt: number | null,
  options?: {
    renderedBody?: string
    expectedStatuses?: readonly OutboxGateStatus[]
  }
): boolean {
  return runLifecycleWriteTransaction(db.db, 'update_outbox_send_intent', () => {
    const expected = options?.expectedStatuses
    const statusGuard =
      expected && expected.length > 0
        ? ` AND gate_status IN (${expected.map(() => '?').join(', ')})`
        : ''
    const guardArgs = expected && expected.length > 0 ? [...expected] : []
    const result =
      options?.renderedBody !== undefined
        ? db.db
            .prepare(
              `UPDATE outbox_send_intents
               SET rendered_body = ?, gate_status = ?, delivered_at = ?
               WHERE intent_id = ?${statusGuard}`
            )
            .run(options.renderedBody, gateStatus, deliveredAt, intentId, ...guardArgs)
        : db.db
            .prepare(
              `UPDATE outbox_send_intents
               SET gate_status = ?, delivered_at = ?
               WHERE intent_id = ?${statusGuard}`
            )
            .run(gateStatus, deliveredAt, intentId, ...guardArgs)
    return Number(result.changes ?? 0) > 0
  })
}

/** Atomically claims focus-deferred `queued` outbox intents only (never touches `pending_confirm`). */
export function claimQueuedOutboxIntents(db: OrchestrationDb, now: number): OutboxSendIntent[] {
  return runLifecycleWriteTransaction(db.db, 'claim_queued_outbox_intents', () => {
    const rows = db.db
      .prepare(
        `SELECT intent_id, proposer_session_id, target_channel_anchor, severity,
                rendered_body, tainted_external, m3_grant_token, gate_status,
                created_at, delivered_at
         FROM outbox_send_intents
         WHERE gate_status = 'queued'
         ORDER BY created_at ASC LIMIT 50`
      )
      .all()
    const intents: OutboxSendIntent[] = []
    for (const raw of rows) {
      const parsed = parseOutboxIntentRow(raw)
      if (!parsed) {
        continue
      }
      const intent: OutboxSendIntent = {
        ...parsed,
        gateStatus: 'delivered',
        deliveredAt: now
      }
      db.db
        .prepare(
          `UPDATE outbox_send_intents
           SET gate_status = 'delivered', delivered_at = ?
           WHERE intent_id = ? AND gate_status = 'queued'`
        )
        .run(now, intent.intentId)
      intents.push(intent)
    }
    return intents
  })
}
