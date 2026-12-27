// Orchestration lease and verification close-blocker inspection for BotItem close guard (SRC-16).
import type {
  BotItemIncompleteVerification,
  BotItemPendingAsk
} from '../../shared/bots/bot-item-open-work'
import { isTaskVerificationSatisfied } from '../runtime/orchestration/coordinator/dag-verification-gate'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

/** Inspects pending linked asks (dispatch-linked and primary-chat item-linked) and incomplete verification tasks. */
export function inspectLinkedOrchestrationCloseBlockers(
  db: OrchestrationDb,
  dispatchIds: readonly string[],
  itemUid?: string | null
): {
  pendingAsks: BotItemPendingAsk[]
  incompleteVerifications: BotItemIncompleteVerification[]
} {
  const uniqueIds = [...new Set(dispatchIds.filter(Boolean))]
  const trimmedItemUid = itemUid?.trim() || null
  const pendingByAskId = new Map<string, BotItemPendingAsk>()
  const incompleteVerifications: BotItemIncompleteVerification[] = []

  if (uniqueIds.length > 0) {
    const placeholders = uniqueIds.map(() => '?').join(', ')
    const leaseRows = db.db
      .prepare(
        `SELECT ask_id, target_bot, state
         FROM cross_bot_watchdog_leases
         WHERE dispatch_id IN (${placeholders})
           AND state IN ('active', 'nudged', 'paused_auth_challenge')`
      )
      .all(...uniqueIds)
    for (const row of leaseRows) {
      const askId = String(row.ask_id)
      pendingByAskId.set(askId, {
        askId,
        targetBot: String(row.target_bot),
        state: String(row.state)
      })
    }

    const taskRows = db.db
      .prepare(
        `SELECT DISTINCT t.id, t.mandate_tier, t.verification_status
         FROM dispatch_contexts d
         JOIN tasks t ON t.id = d.task_id
         WHERE d.id IN (${placeholders})`
      )
      .all(...uniqueIds)
    for (const row of taskRows) {
      const mandateTier =
        row.mandate_tier === 'M2_REVERSIBLE_ROUTINE' || row.mandate_tier === 'M3_HIGH_IMPACT_GATED'
          ? row.mandate_tier
          : 'M1_READ_AND_REPORT'
      const verificationStatus =
        row.verification_status === 'step1_passed' ||
        row.verification_status === 'verified' ||
        row.verification_status === 'rejected'
          ? row.verification_status
          : 'unverified'
      if (
        !isTaskVerificationSatisfied({
          mandate_tier: mandateTier,
          verification_status: verificationStatus
        })
      ) {
        incompleteVerifications.push({
          taskId: String(row.id),
          mandateTier,
          verificationStatus
        })
      }
    }
  }

  if (trimmedItemUid) {
    const itemLinkedRows = db.db
      .prepare(
        `SELECT l.ask_id, l.target_bot, l.state
         FROM cross_bot_watchdog_leases l
         JOIN messages m ON m.id = l.ask_id
         WHERE l.state IN ('active', 'nudged', 'paused_auth_challenge')
           AND (
             json_extract(m.payload, '$.item') = ?
             OR json_extract(m.payload, '$.itemUid') = ?
             OR json_extract(m.payload, '$.botRequest.item') = ?
             OR json_extract(m.payload, '$.botRequest.itemUid') = ?
           )`
      )
      .all(trimmedItemUid, trimmedItemUid, trimmedItemUid, trimmedItemUid)
    for (const row of itemLinkedRows) {
      const askId = String(row.ask_id)
      if (!pendingByAskId.has(askId)) {
        pendingByAskId.set(askId, {
          askId,
          targetBot: String(row.target_bot),
          state: String(row.state)
        })
      }
    }
  }

  return { pendingAsks: [...pendingByAskId.values()], incompleteVerifications }
}
