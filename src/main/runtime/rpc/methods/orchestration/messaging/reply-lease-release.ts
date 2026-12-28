// Atomic post-probe lease release, SLA timer cancellation, and staging commit for SRC-19.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { DeliverableArtifactMetadata } from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import {
  commitCrossBotDispatchStagingOnReply,
  resolveCrossBotDispatchLeaseOnReply
} from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  commitStagedWritableDir,
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../../../bots/execution-surface-provisioner'
import type { MountPathValidationOptions } from '../../../../../bot-capabilities/mount-path-policy'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { VerifierVerdict } from '../../../../orchestration/coordinator/verification/composable-verification-gate'
import {
  runLiveReplyVerificationPipeline,
  type LiveReplyVerificationInput,
  type LiveReplyVerificationOutput
} from '../../../../orchestration/coordinator/verification/reply-verification-lifecycle'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { CrossBotAskWatchdog } from '../../../../orchestration/workers/turn-stops/cross-bot-ask-watchdog'
import { cancelRuntimeWatchdogLease } from '../../../../orchestration/workers/turn-stops/harness-rpc-activity-registry'
import {
  anchorStagedReplyArtifactsToCas,
  cleanupUnverifiedStagedArtifacts,
  stageReplyArtifactsForRecipient,
  type ReplyArtifactInput
} from './reply-artifacts'

/** Stages reply artifacts without CAS write, runs Step 1/verifier probes, then anchors to CAS only on pass. */
export async function stageVerifyAndAnchorReplyArtifacts(input: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  recipient: { to: string; runId?: string }
  orchestrationCaller: OrchestrationEntryCaller | undefined
  replyBody: string
  artifacts: readonly ReplyArtifactInput[] | undefined
  stateDirectory?: string
  memoryRoot?: string
  runVerifier?: LiveReplyVerificationInput['runVerifier']
}): Promise<{
  stagedArtifacts: DeliverableArtifactMetadata[]
  verifiedReply: LiveReplyVerificationOutput
}> {
  const recipientSessionId =
    parseOrcaSessionAddress(input.recipient.to) ??
    (input.recipient.runId
      ? (input.db.getRun(input.recipient.runId)?.coordinator_orca_session_id ?? null)
      : null)
  const stagedArtifacts = await stageReplyArtifactsForRecipient({
    runtime: input.runtime,
    db: input.db,
    original: input.original,
    recipient: input.recipient,
    orchestrationCaller: input.orchestrationCaller,
    artifacts: input.artifacts,
    anchorToCas: false,
    stateDirectory: input.stateDirectory
  })
  let verifiedReply: LiveReplyVerificationOutput
  try {
    verifiedReply = await runLiveReplyVerificationPipeline({
      db: input.db,
      askId: input.original.id,
      replyBody: input.replyBody,
      recipientSessionId,
      stagedArtifacts,
      userDataPath: input.stateDirectory,
      memoryRoot: input.memoryRoot,
      runVerifier: input.runVerifier
    })
    if (verifiedReply.verdict?.verdict === 'REJECT') {
      const reasons = verifiedReply.verdict.reasons
      throw new OrchestrationError(
        'verifier_rejected',
        reasons.join(' ').trim() || 'Blind verifier rejected reply.',
        { effectsApplied: false, reasons }
      )
    }
  } catch (error) {
    await cleanupUnverifiedStagedArtifacts({
      stagedArtifacts,
      recipientSessionId,
      stateDirectory: input.stateDirectory
    })
    throw error
  }
  await anchorStagedReplyArtifactsToCas({
    stagedArtifacts,
    recipientSessionId,
    stateDirectory: input.stateDirectory
  })
  return { stagedArtifacts, verifiedReply }
}

export type ReleaseLeaseAfterVerifiedReplyResult = {
  released: boolean
  lease: WatchdogLeaseRecord | null
  committedFiles: string[]
  timerCancelled: boolean
}

function parseWritablePathsFromLease(mountedResourcesJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (typeof parsed !== 'object' || parsed === null || !('writablePaths' in parsed)) {
      return []
    }
    const list = parsed.writablePaths
    return Array.isArray(list)
      ? list.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
        )
      : []
  } catch {
    return []
  }
}

/**
 * Upon passing Step 1 probes on an ask reply:
 * 1) Cancels any armed SLA timer on the watchdog (explicit or installed runtime watchdog)
 * 2) Commits staged `.orca-staging/<dispatchId>/` outputs into their target `writablePaths`
 * 3) Atomically transitions lease to `resolved`, incrementing `lease_epoch + 1` and freeing `surface_lock_key`
 */
export async function releaseLeaseAfterVerifiedReply(input: {
  db: OrchestrationDb
  askId: string
  verdict?: VerifierVerdict | null
  watchdog?: Pick<CrossBotAskWatchdog, 'cancelSlaTimer'> | null
  pathOptions?: MountPathValidationOptions
  skipStagingCommit?: boolean
  now?: number
}): Promise<ReleaseLeaseAfterVerifiedReplyResult> {
  const existing = getWatchdogLease(input.db, input.askId)
  if (input.verdict?.verdict === 'REJECT') {
    return { released: false, lease: existing, committedFiles: [], timerCancelled: false }
  }
  if (!existing || (existing.state !== 'active' && existing.state !== 'nudged')) {
    return { released: false, lease: existing, committedFiles: [], timerCancelled: false }
  }

  const timerCancelled =
    (input.watchdog?.cancelSlaTimer(input.askId) ?? false) ||
    cancelRuntimeWatchdogLease(input.db, input.askId)

  const committedFiles: string[] = []
  if (!input.skipStagingCommit) {
    const surfaceCommit = await commitCrossBotDispatchStagingOnReply(
      input.db,
      input.askId,
      input.pathOptions
    )
    committedFiles.push(...surfaceCommit.committedFiles)
    if (existing.dispatchId) {
      for (const writablePath of parseWritablePathsFromLease(existing.mountedResourcesJson)) {
        const stagingDir = join(writablePath, '.orca-staging', existing.dispatchId)
        const stat = await lstat(stagingDir).catch(() => null)
        if (!stat || !stat.isDirectory()) {
          continue
        }
        const committed = await commitStagedWritableDir({
          ...input.pathOptions,
          writablePath,
          dispatchId: existing.dispatchId
        })
        committedFiles.push(...committed.committedFiles)
      }
    }
  }

  const resolved = resolveCrossBotDispatchLeaseOnReply(input.db, input.askId, input.now)
  return {
    released: resolved !== null,
    lease: resolved,
    committedFiles,
    timerCancelled
  }
}
