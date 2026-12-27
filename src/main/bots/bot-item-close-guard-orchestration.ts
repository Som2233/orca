// Orchestration lease and verification close-blocker inspection for BotItem close guard (SRC-16).
import type {
  BotItemIncompleteVerification,
  BotItemPendingAsk
} from '../../shared/bots/bot-item-open-work'
import { isTaskVerificationSatisfied } from '../runtime/orchestration/coordinator/dag-verification-gate'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

/** Inspects pending linked asks and incomplete verification tasks for multi-surface close guard. */
export function inspectLinkedOrchestrationCloseBlockers(
  db: OrchestrationDb,
  dispatchIds: readonly string[]
): {
  pendingAsks: BotItemPendingAsk[]
  incompleteVerifications: BotItemIncompleteVerification[]
} {
  const uniqueIds = [...new Set(dispatchIds.filter(Boolean))]
  if (uniqueIds.length === 0) {
    return { pendingAsks: [], incompleteVerifications: [] }
  }
  const placeholders = uniqueIds.map(() => '?').join(', ')
  const leaseRows = db.db
    .prepare(
      `SELECT ask_id, target_bot, state
       FROM cross_bot_watchdog_leases
       WHERE dispatch_id IN (${placeholders})
         AND state IN ('active', 'nudged', 'paused_auth_challenge')`
    )
    .all(...uniqueIds)
  const pendingAsks: BotItemPendingAsk[] = leaseRows.map((row) => ({
    askId: String(row.ask_id),
    targetBot: String(row.target_bot),
    state: String(row.state)
  }))

  const taskRows = db.db
    .prepare(
      `SELECT DISTINCT t.id, t.mandate_tier, t.verification_status
       FROM dispatch_contexts d
       JOIN tasks t ON t.id = d.task_id
       WHERE d.id IN (${placeholders})`
    )
    .all(...uniqueIds)
  const incompleteVerifications: BotItemIncompleteVerification[] = []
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
  return { pendingAsks, incompleteVerifications }
}
