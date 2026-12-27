// Live reply verification pipeline wiring Step 1 composable probes, 4k firewall, and blind verifier (SRC-15).
import { join } from 'node:path'
import type { DeliverableArtifactMetadata } from '../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { BotCapabilityBundleStore } from '../../../../bot-capabilities/bot-capability-bundle-store'
import { getWatchdogLease } from '../../../../bots/execution-surface-provisioner'
import { transcribePitfallNote } from '../../../../memory/event-note-transcriber'
import { nativeChatScratchFolderFor } from '../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import {
  dispatchBlindVerifier,
  resolveActiveProbesForDispatch,
  runComposableStep1Probes,
  truncateOrcaDeliveredPayload,
  type StagedArtifactForProbe,
  type VerifierProviderKind,
  type VerifierVerdict
} from './composable-verification-gate'

export type LiveReplyVerificationInput = {
  db: OrchestrationDb
  askId: string
  replyBody: string
  recipientSessionId?: string | null
  stagedArtifacts?: readonly DeliverableArtifactMetadata[]
  userDataPath?: string
  memoryRoot?: string
  verifierProviderKind?: VerifierProviderKind
  runVerifier?: Parameters<typeof dispatchBlindVerifier>[0]['runVerifier']
}

export type LiveReplyVerificationOutput = {
  body: string
  truncated: boolean
  spillPath: string | null
  verificationRan: boolean
  verdict: VerifierVerdict | null
}

function resolveStagedArtifactPaths(
  stagedArtifacts: readonly DeliverableArtifactMetadata[] | undefined,
  recipientSessionId: string | null | undefined,
  userDataPath: string
): StagedArtifactForProbe[] {
  if (!stagedArtifacts || stagedArtifacts.length === 0 || !recipientSessionId) {
    return []
  }
  const scratchDir = nativeChatScratchFolderFor(userDataPath, recipientSessionId)
  return stagedArtifacts.map((artifact) => ({
    ...artifact,
    absolutePath: join(scratchDir, artifact.file)
  }))
}

/**
 * Runs live Step 1 composable probes, 4,000-token payload truncation firewall, and M1/M2+ blind
 * verifier dispatch for harness-leased cross-bot replies. Non-leased ordinary chats pass through.
 */
export async function runLiveReplyVerificationPipeline(
  input: LiveReplyVerificationInput
): Promise<LiveReplyVerificationOutput> {
  const lease = getWatchdogLease(input.db, input.askId)
  if (!lease) {
    return {
      body: input.replyBody,
      truncated: false,
      spillPath: null,
      verificationRan: false,
      verdict: null
    }
  }

  const userDataPath = input.userDataPath ?? getProfileUserDataPath()
  const bundle = new BotCapabilityBundleStore(input.db, { userDataPath }).getActiveBundle(
    lease.targetBot
  )
  const artifacts = resolveStagedArtifactPaths(
    input.stagedArtifacts,
    input.recipientSessionId,
    userDataPath
  )
  const activeProbes = resolveActiveProbesForDispatch({
    bundle,
    hasDocumentArtifacts: artifacts.length > 0,
    hasStateMutation: false
  })
  const probeOutcome = await runComposableStep1Probes({
    probes: activeProbes,
    replyBody: input.replyBody,
    artifacts,
    userDataPath
  })
  if (!probeOutcome.passed) {
    await transcribePitfallNote({
      scope: `bot-${lease.targetBot}`,
      reason: 'step1_probe_rejected',
      summary: `Step 1 verification probes rejected reply for ask ${lease.askId}`,
      evidenceLines: probeOutcome.remediations.map((r) => `${r.probe}:${r.code}: ${r.message}`),
      callerSessionId: lease.orcaSessionId,
      dispatchId: lease.dispatchId,
      askId: lease.askId,
      db: input.db,
      memoryRoot: input.memoryRoot
    }).catch(() => undefined)
    throw new OrchestrationError(
      'step1_probe_failed',
      `Reply failed Step 1 verification probes: ${probeOutcome.remediations.map((r) => r.message).join(' ')}`,
      { remediations: probeOutcome.remediations }
    )
  }

  const spillDir = join(userDataPath, 'control-plane', 'payload-spills')
  const firewalled = await truncateOrcaDeliveredPayload({
    payload: input.replyBody,
    spillDir,
    label: `reply-${lease.askId}`
  })

  let verdict: VerifierVerdict | null = null
  if (lease.dispatchId) {
    const dispatchRow = input.db.db
      .prepare('SELECT task_id FROM dispatch_contexts WHERE id = ?')
      .get(lease.dispatchId)
    const taskId = typeof dispatchRow?.task_id === 'string' ? dispatchRow.task_id : null
    if (taskId) {
      const task = input.db.getTask(taskId)
      if (task) {
        const verified = await dispatchBlindVerifier({
          db: input.db,
          taskId: task.id,
          mandateTier: task.mandate_tier,
          scopeKey: `bot-${lease.targetBot}`,
          evidence: {
            verbatimRequest: task.spec,
            mandateTier: task.mandate_tier,
            scopeRedlines: '',
            stagedArtifacts: input.stagedArtifacts,
            spillDir
          },
          verifierProviderKind: input.verifierProviderKind ?? 'other',
          runVerifier: input.runVerifier,
          dispatchId: lease.dispatchId,
          askId: lease.askId,
          callerSessionId: lease.orcaSessionId,
          memoryRoot: input.memoryRoot
        })
        verdict = verified.verdict
      }
    }
  }

  return {
    body: firewalled.text,
    truncated: firewalled.truncated,
    spillPath: firewalled.spillPath,
    verificationRan: true,
    verdict
  }
}
