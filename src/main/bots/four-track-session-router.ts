// Four-track session routing and Track 3/4-only Zero-Context Host Bypass (SRC-23).
import type { BotCapabilityMandateTier } from '#shared/bot-capabilities/bot-capabilities-types'
import type { DeliverableArtifactMetadata } from '#shared/native-chat/artifacts/deliverable-artifact-types'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export type SessionTrackKind =
  | 'track1_owner_home'
  | 'track2_connector_side'
  | 'track3_cron_ephemeral'
  | 'track4_event_ephemeral'

export type TrackClassificationInput = {
  isOwnerHomeChat: boolean
  hasExternalConversationLink: boolean
  automationTrigger?: 'schedule' | 'event' | 'manual' | null
  isEphemeralAutomationChat?: boolean
}

/** Classifies a bot session into one of the four primary isolation tracks. */
export function classifySessionTrack(input: TrackClassificationInput): SessionTrackKind {
  if (input.automationTrigger === 'schedule') {
    return 'track3_cron_ephemeral'
  }
  if (input.automationTrigger === 'event') {
    return 'track4_event_ephemeral'
  }
  if (input.isEphemeralAutomationChat && !input.isOwnerHomeChat) {
    return 'track3_cron_ephemeral'
  }
  if (input.hasExternalConversationLink && !input.isOwnerHomeChat) {
    return 'track2_connector_side'
  }
  return 'track1_owner_home'
}

export type ZeroContextBypassEvaluationInput = {
  track: SessionTrackKind
  verificationPassed: boolean
  mandateTier: BotCapabilityMandateTier
  hasAnomaly: boolean
  artifacts: readonly DeliverableArtifactMetadata[]
}

export type ZeroContextBypassDecision = {
  bypass: boolean
  reason: string
  /** Track 1/2 human tasks MUST deliver a concise completion receipt + deliverable artifact card to origin. */
  deliverReceiptToOrigin: boolean
  primaryTokensUsed: 0 | null
  preserveDeliverablesInCas: boolean
}

/**
 * Strictly scopes Zero-Context Host Bypass to Track 3/4 green background tasks.
 * Track 1 (Owner Home Chat) and Track 2 (Connector Side Chats) ALWAYS deliver a concise
 * completion receipt and NativeChatDeliverableArtifactCard back to their originating session.
 */
export function evaluateZeroContextHostBypass(
  input: ZeroContextBypassEvaluationInput
): ZeroContextBypassDecision {
  const isTrack3Or4 =
    input.track === 'track3_cron_ephemeral' || input.track === 'track4_event_ephemeral'
  if (!isTrack3Or4) {
    return {
      bypass: false,
      reason: 'human_origin_requires_receipt_and_artifact_card',
      deliverReceiptToOrigin: true,
      primaryTokensUsed: null,
      preserveDeliverablesInCas: input.artifacts.length > 0
    }
  }
  if (!input.verificationPassed) {
    return {
      bypass: false,
      reason: 'verification_not_passed',
      deliverReceiptToOrigin: true,
      primaryTokensUsed: null,
      preserveDeliverablesInCas: input.artifacts.length > 0
    }
  }
  if (input.hasAnomaly) {
    return {
      bypass: false,
      reason: 'background_anomaly_requires_escalation',
      deliverReceiptToOrigin: true,
      primaryTokensUsed: null,
      preserveDeliverablesInCas: input.artifacts.length > 0
    }
  }
  if (input.mandateTier === 'M3_HIGH_IMPACT_GATED') {
    return {
      bypass: false,
      reason: 'm3_requires_explicit_receipt',
      deliverReceiptToOrigin: true,
      primaryTokensUsed: null,
      preserveDeliverablesInCas: input.artifacts.length > 0
    }
  }
  return {
    bypass: true,
    reason: 'track3_4_green_zero_context_host_bypass',
    deliverReceiptToOrigin: false,
    primaryTokensUsed: 0,
    preserveDeliverablesInCas: input.artifacts.length > 0
  }
}

export type ZeroContextBypassExecutionResult = {
  bypassed: boolean
  taskId: string | null
  verificationStatus: 'step1_passed' | 'verified' | null
  casArtifactDigests: readonly string[]
  primaryTokensUsed: 0
  track1NoiseBytes: 0
}

/**
 * Closes a green Track 3/4 task directly in SQLite while preserving CAS deliverables
 * with 0 primary tokens and 0 Track 1 home chat noise.
 */
export function executeZeroContextHostBypass(
  db: OrchestrationDb,
  input: {
    taskId?: string | null
    askId?: string | null
    mandateTier: BotCapabilityMandateTier
    artifacts: readonly DeliverableArtifactMetadata[]
    now?: number
  }
): ZeroContextBypassExecutionResult {
  const verificationStatus: 'step1_passed' | 'verified' =
    input.mandateTier === 'M1_READ_AND_REPORT' ? 'step1_passed' : 'verified'
  const casArtifactDigests = input.artifacts
    .map((artifact) => artifact.sha256)
    .filter((digest): digest is string => typeof digest === 'string' && digest.length === 64)

  runLifecycleWriteTransaction(db.db, 'zero_context_host_bypass_close', () => {
    if (input.taskId) {
      db.updateTaskStatus(input.taskId, 'completed')
      db.updateTaskVerificationStatus(input.taskId, verificationStatus)
    }
    if (input.askId) {
      db.db.prepare(`UPDATE messages SET read = 1 WHERE id = ?`).run(input.askId)
    }
  })

  return {
    bypassed: true,
    taskId: input.taskId ?? null,
    verificationStatus,
    casArtifactDigests,
    primaryTokensUsed: 0,
    track1NoiseBytes: 0
  }
}

/** Returns true when a Track 3/4 automation outcome (skipped_precheck or NO_REPLY) must produce 0 memory writes. */
export function shouldSkipMemoryWriteForQuietAutomation(input: {
  isAutomationRun: boolean
  status?: string | null
  assistantText?: string | null
}): boolean {
  if (input.status === 'skipped_precheck') {
    return true
  }
  if (input.isAutomationRun && input.assistantText !== undefined && input.assistantText !== null) {
    return isQuietBotResult(input.assistantText.trim())
  }
  return false
}

/**
 * Evaluates and executes Track 3/4-only Zero-Context Host Bypass during `orchestration.reply`.
 * Returns null for Track 1/2 human-initiated sessions so concise receipts & artifact cards always deliver.
 */
export function maybeBypassTrack34ReplyOnHost(params: {
  db: OrchestrationDb
  recipientSessionId: string | null
  askId: string
  verificationPassed: boolean
  hasAnomaly: boolean
  artifacts: readonly DeliverableArtifactMetadata[]
}): ZeroContextBypassExecutionResult | null {
  if (!params.recipientSessionId) {
    return null
  }
  const actsFor = params.db.getBotConversationActsFor(params.recipientSessionId)
  if (!actsFor?.automationId) {
    return null
  }
  const trigger = actsFor.triggeredBy?.event ? 'event' : 'schedule'
  const track = classifySessionTrack({
    isOwnerHomeChat: false,
    hasExternalConversationLink: false,
    automationTrigger: trigger,
    isEphemeralAutomationChat: true
  })
  const leaseRow = params.db.db
    .prepare(
      `SELECT d.task_id, t.mandate_tier
       FROM cross_bot_watchdog_leases l
       LEFT JOIN dispatch_contexts d ON d.id = l.dispatch_id
       LEFT JOIN tasks t ON t.id = d.task_id
       WHERE l.ask_id = ? LIMIT 1`
    )
    .get(params.askId)
  const taskId = typeof leaseRow?.task_id === 'string' ? leaseRow.task_id : null
  const rawTier = leaseRow?.mandate_tier
  const mandateTier: BotCapabilityMandateTier =
    rawTier === 'M1_READ_AND_REPORT' ||
    rawTier === 'M2_REVERSIBLE_ROUTINE' ||
    rawTier === 'M3_HIGH_IMPACT_GATED'
      ? rawTier
      : 'M1_READ_AND_REPORT'
  const decision = evaluateZeroContextHostBypass({
    track,
    verificationPassed: params.verificationPassed,
    mandateTier,
    hasAnomaly: params.hasAnomaly,
    artifacts: params.artifacts
  })
  if (!decision.bypass) {
    return null
  }
  return executeZeroContextHostBypass(params.db, {
    taskId,
    askId: params.askId,
    mandateTier,
    artifacts: params.artifacts
  })
}

/**
 * Derives verification outcome from `verifiedReply` (never hardcoding pass), rejects failed/REJECT
 * replies before any Track 3/4 bypass or lease release, and executes bypass only for green Track 3/4.
 */
export function resolveVerifiedReplyTrack34Bypass(params: {
  db: OrchestrationDb
  recipientSessionId: string | null
  askId: string
  verifiedReply: { verdict: { verdict: 'PASS' | 'REJECT'; reasons?: readonly string[] } | null }
  artifacts: readonly DeliverableArtifactMetadata[]
}): ZeroContextBypassExecutionResult | null {
  const verifierRejected = params.verifiedReply.verdict?.verdict === 'REJECT'
  const step1Failed = Reflect.get(params.verifiedReply, 'step1Passed') === false
  const verificationPassed = !verifierRejected && !step1Failed
  const hasAnomaly = verifierRejected || step1Failed
  if (!verificationPassed) {
    const reasons = params.verifiedReply.verdict?.reasons?.filter(Boolean).join('; ')
    throw new OrchestrationError(
      'verifier_rejected',
      reasons
        ? `Verifier rejected reply: ${reasons}`
        : `Reply verification failed for ${params.askId}.`,
      { effectsApplied: false, reasons: params.verifiedReply.verdict?.reasons ?? [] }
    )
  }
  return maybeBypassTrack34ReplyOnHost({
    db: params.db,
    recipientSessionId: params.recipientSessionId,
    askId: params.askId,
    verificationPassed,
    hasAnomaly,
    artifacts: params.artifacts
  })
}

export async function tryBypassVerifiedTrack34Reply(params: {
  db: OrchestrationDb
  recipientSessionId: string | null
  askId: string
  verifiedReply: { verdict: { verdict: 'PASS' | 'REJECT'; reasons?: readonly string[] } | null }
  artifacts: readonly DeliverableArtifactMetadata[]
  releaseLease: () => Promise<unknown>
}): Promise<ZeroContextBypassExecutionResult | null> {
  const bypass = resolveVerifiedReplyTrack34Bypass(params)
  if (!bypass) {
    return null
  }
  await params.releaseLease().catch(() => undefined)
  return bypass
}
