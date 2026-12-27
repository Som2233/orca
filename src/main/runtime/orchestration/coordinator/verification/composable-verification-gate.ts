// Composable verification gate, blind evidence bundle, and default-agent read-only verifier (SRC-15).
import type { AgentSessionCapabilities } from '#shared/agent-session/capabilities/agent-session-capabilities'
import type { BotCapabilityMandateTier } from '#shared/bot-capabilities/bot-capabilities-types'
import type { DeliverableArtifactMetadata } from '../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { toolFreeSession, type ReadOnlySessionMode } from '../../../../bots/bot-look-around-policy'
import { piToolLimit } from '../../../../pi/rpc/launch/rpc-launch'
import {
  transcribePitfallNote,
  transcribeWorkflowCandidate
} from '../../../../memory/event-note-transcriber'
import { inferScopeFromMemoryPath, recordMemoryHit } from '../../../../memory/workflow-hit-tracker'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { TaskVerificationStatus } from '../../db/task-row-record'
import { truncateOrcaDeliveredPayload } from './payload-firewall'

export {
  resolveActiveProbesForDispatch,
  runComposableStep1Probes,
  type ComposableStep1ProbesResult,
  type ProbeRemediationItem,
  type ProbeResolutionInput,
  type RunComposableStep1ProbesInput,
  type StagedArtifactForProbe
} from './composable-verification-probes'
export {
  estimateCjkSafeTokens,
  ORCA_PAYLOAD_FIREWALL_HEAD_TOKENS,
  ORCA_PAYLOAD_FIREWALL_MAX_TOKENS,
  ORCA_PAYLOAD_FIREWALL_TAIL_TOKENS,
  truncateOrcaDeliveredPayload,
  type PayloadFirewallInput,
  type PayloadFirewallResult
} from './payload-firewall'

export type VerifierProviderKind = 'claude' | 'codex' | 'acp' | 'pi' | 'other'

export type VerifierReadOnlyPlan = {
  readOnlyMode: ReadOnlySessionMode
  toolFree: boolean
  useAcpToolFreeFolder: boolean
  piTools: 'none' | 'read' | null
  readOnlyEvidenceDirOnly: boolean
  capabilitiesObserved: Partial<AgentSessionCapabilities>
}

/**
 * Passively adapts ReadOnlySessionMode to whatever default Agent is configured on `verifier`
 * without rejecting or filtering any engine brand or tier.
 */
export function resolveVerifierReadOnlyPlan(input: {
  providerKind: VerifierProviderKind
  capabilities?: Partial<AgentSessionCapabilities> | null
  needsWorkspaceRead?: boolean
}): VerifierReadOnlyPlan {
  const readOnlyMode: ReadOnlySessionMode = input.needsWorkspaceRead ? 'look-around' : 'reply-only'
  const toolFree = toolFreeSession(readOnlyMode)
  const useAcpToolFreeFolder = input.providerKind === 'acp' && toolFree
  const piTools =
    input.providerKind === 'pi'
      ? piToolLimit(readOnlyMode, { status: 'ready', version: '1.0.4' })
      : null
  return {
    readOnlyMode,
    toolFree,
    useAcpToolFreeFolder,
    piTools,
    readOnlyEvidenceDirOnly: true,
    capabilitiesObserved: input.capabilities ?? {}
  }
}

export type BlindEvidenceBundleInput = {
  verbatimRequest: string
  mandateTier: BotCapabilityMandateTier
  scopeRedlines: string
  objectiveDiff?: string
  receipts?: readonly Record<string, unknown>[]
  stagedArtifacts?: readonly Pick<
    DeliverableArtifactMetadata,
    'file' | 'name' | 'sha256' | 'sizeBytes'
  >[]
  spillDir: string
  /** Worker chat transcripts and excuses are explicitly excluded from the blind bundle. */
  workerChatDrafts?: readonly string[]
}

export type BlindEvidenceBundle = {
  prompt: string
  truncated: boolean
  spillPath: string | null
  artifactNames: string[]
}

/** Builds a clean objective evidence bundle for blind verifier review, excluding worker chat/excuses. */
export async function buildBlindEvidenceBundle(
  input: BlindEvidenceBundleInput
): Promise<BlindEvidenceBundle> {
  const artifactLines = (input.stagedArtifacts ?? []).map(
    (artifact) =>
      `- ${artifact.name} (${artifact.file}, ${artifact.sizeBytes} bytes${artifact.sha256 ? `, sha256:${artifact.sha256}` : ''})`
  )
  const receiptBlocks = (input.receipts ?? []).map((receipt) => JSON.stringify(receipt, null, 2))
  const rawBundle = [
    '# Blind Verifier Objective Evidence Bundle',
    '## 1. Verbatim Request',
    input.verbatimRequest.trim(),
    '',
    `## 2. Mandate Tier`,
    input.mandateTier,
    '',
    '## 3. Scope Redlines (SCOPE.md ## 红线)',
    input.scopeRedlines.trim() || '(none)',
    '',
    '## 4. Objective Diffs & Receipts',
    input.objectiveDiff?.trim() ? input.objectiveDiff.trim() : '(no diff)',
    ...(receiptBlocks.length > 0 ? ['', ...receiptBlocks] : []),
    '',
    '## 5. Staged Deliverables (--artifact)',
    ...(artifactLines.length > 0 ? artifactLines : ['(none)'])
  ].join('\n')

  const firewalled = await truncateOrcaDeliveredPayload({
    payload: rawBundle,
    spillDir: input.spillDir,
    label: 'blind-evidence'
  })
  return {
    prompt: firewalled.text,
    truncated: firewalled.truncated,
    spillPath: firewalled.spillPath,
    artifactNames: (input.stagedArtifacts ?? []).map((a) => a.name)
  }
}

export type VerifierVerdict = {
  verdict: 'PASS' | 'REJECT'
  reasons: string[]
}

export type DispatchBlindVerifierInput = {
  db: OrchestrationDb
  taskId: string
  mandateTier: BotCapabilityMandateTier
  scopeKey: string
  evidence: BlindEvidenceBundleInput
  verifierProviderKind: VerifierProviderKind
  verifierCapabilities?: Partial<AgentSessionCapabilities> | null
  runVerifier?: (args: {
    bundle: BlindEvidenceBundle
    readOnlyPlan: VerifierReadOnlyPlan
  }) => Promise<VerifierVerdict>
  dispatchId?: string | null
  askId?: string | null
  callerSessionId?: string | null
  workflowCandidate?: {
    title: string
    trigger: string
    steps: readonly string[]
    verificationCommand?: string
  } | null
  referencedMemoryPaths?: readonly string[]
  memoryRoot?: string
  now?: Date
}

export type DispatchBlindVerifierResult = {
  verificationStatus: TaskVerificationStatus
  dispatchedVerifier: boolean
  readOnlyPlan: VerifierReadOnlyPlan | null
  verdict: VerifierVerdict | null
  bundle: BlindEvidenceBundle | null
}

function setTaskVerificationStatus(
  db: OrchestrationDb,
  taskId: string,
  status: TaskVerificationStatus
): void {
  db.updateTaskVerificationStatus(taskId, status)
}

/**
 * Completes M1 immediately at `step1_passed`; dispatches M2+ to default-agent read-only `verifier`
 * with a clean blind evidence bundle and transcribes pitfall/workflow-candidate notes on verdict.
 */
export async function dispatchBlindVerifier(
  input: DispatchBlindVerifierInput
): Promise<DispatchBlindVerifierResult> {
  if (input.mandateTier === 'M1_READ_AND_REPORT') {
    setTaskVerificationStatus(input.db, input.taskId, 'step1_passed')
    for (const memPath of input.referencedMemoryPaths ?? []) {
      await recordMemoryHit(
        {
          path: memPath,
          scope: inferScopeFromMemoryPath(memPath),
          runId: input.dispatchId ?? input.taskId,
          actor: input.callerSessionId ?? 'worker',
          used: true
        },
        { memoryRoot: input.memoryRoot, now: input.now ? () => input.now!.getTime() : undefined }
      ).catch(() => undefined)
    }
    return {
      verificationStatus: 'step1_passed',
      dispatchedVerifier: false,
      readOnlyPlan: null,
      verdict: null,
      bundle: null
    }
  }

  const bundle = await buildBlindEvidenceBundle(input.evidence)
  const readOnlyPlan = resolveVerifierReadOnlyPlan({
    providerKind: input.verifierProviderKind,
    capabilities: input.verifierCapabilities,
    needsWorkspaceRead: Boolean(input.evidence.objectiveDiff)
  })

  if (!input.runVerifier) {
    setTaskVerificationStatus(input.db, input.taskId, 'step1_passed')
    return {
      verificationStatus: 'step1_passed',
      dispatchedVerifier: false,
      readOnlyPlan,
      verdict: null,
      bundle
    }
  }

  setTaskVerificationStatus(input.db, input.taskId, 'step1_passed')
  const verdict = await input.runVerifier({ bundle, readOnlyPlan })
  if (verdict.verdict === 'PASS') {
    setTaskVerificationStatus(input.db, input.taskId, 'verified')
    for (const memPath of input.referencedMemoryPaths ?? []) {
      await recordMemoryHit(
        {
          path: memPath,
          scope: inferScopeFromMemoryPath(memPath),
          runId: input.dispatchId ?? input.taskId,
          actor: input.callerSessionId ?? 'verifier',
          used: true
        },
        { memoryRoot: input.memoryRoot, now: input.now ? () => input.now!.getTime() : undefined }
      ).catch(() => undefined)
    }
    if (input.workflowCandidate && input.workflowCandidate.steps.length >= 2) {
      await transcribeWorkflowCandidate({
        scope: 'shared',
        title: input.workflowCandidate.title,
        trigger: input.workflowCandidate.trigger,
        steps: input.workflowCandidate.steps,
        verificationCommand: input.workflowCandidate.verificationCommand,
        callerSessionId: input.callerSessionId,
        dispatchId: input.dispatchId,
        askId: input.askId,
        db: input.db,
        memoryRoot: input.memoryRoot,
        now: input.now
      })
    }
    return {
      verificationStatus: 'verified',
      dispatchedVerifier: true,
      readOnlyPlan,
      verdict,
      bundle
    }
  }

  setTaskVerificationStatus(input.db, input.taskId, 'rejected')
  await transcribePitfallNote({
    scope: input.scopeKey,
    reason: 'verifier_rejected',
    summary: `Blind verifier rejected task ${input.taskId}`,
    evidenceLines: verdict.reasons,
    callerSessionId: input.callerSessionId,
    dispatchId: input.dispatchId,
    askId: input.askId,
    db: input.db,
    memoryRoot: input.memoryRoot,
    now: input.now
  })
  return {
    verificationStatus: 'rejected',
    dispatchedVerifier: true,
    readOnlyPlan,
    verdict,
    bundle
  }
}
