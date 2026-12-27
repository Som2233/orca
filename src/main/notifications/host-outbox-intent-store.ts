// SQLite persistence helpers for outbox_send_intents and channel anchor checks (SRC-24).
import type { OutboxGateStatus, OutboxSendIntent } from '#shared/attention/outbox-gate-types'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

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
  deliveredAt: number | null
): void {
  runLifecycleWriteTransaction(db.db, 'update_outbox_send_intent', () => {
    db.db
      .prepare(
        `UPDATE outbox_send_intents
         SET gate_status = ?, delivered_at = ?
         WHERE intent_id = ?`
      )
      .run(gateStatus, deliveredAt, intentId)
  })
}

/** Atomically claims queued outbox intents and marks them delivered so concurrent flushes never double-send. */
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
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        continue
      }
      const row = Object.fromEntries(Object.entries(raw))
      const severity =
        row.severity === 'L0' || row.severity === 'L1' || row.severity === 'L2'
          ? row.severity
          : 'L2'
      const intent: OutboxSendIntent = {
        intentId: String(row.intent_id ?? ''),
        proposerSessionId: String(row.proposer_session_id ?? ''),
        targetChannelAnchor: String(row.target_channel_anchor ?? ''),
        severity,
        renderedBody: String(row.rendered_body ?? ''),
        taintedExternal: Number(row.tainted_external ?? 0) === 1,
        m3GrantToken: typeof row.m3_grant_token === 'string' ? row.m3_grant_token : null,
        gateStatus: 'delivered',
        createdAt: Number(row.created_at ?? now),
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
