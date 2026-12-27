// Post-approval activation helpers for security_approval_requests (SRC-24 / M-01 / SRC-34).
import type { M3FinalCommitGate, M3GrantMode } from '#shared/programs/standing-program-types'
import { BotCapabilityBundleStore } from '../../../../bot-capabilities/bot-capability-bundle-store'
import { promoteApprovedSkillScript } from '../../../../bot-capabilities/skill-script-promotion'
import type { SecurityApprovalKind } from '../../../../bot-capabilities/security-approval-verification'
import { StandingProgramStore } from '../../../../bots/standing-program-store'
import {
  installApprovedWorkflowSkillToVault,
  type ApprovedSkillVaultInstallPayload,
  type CheckScriptLanguage
} from '../../../../memory/workflow-skill-exporter'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { resumeLeaseAfterAuthChallenge } from '../../../orchestration/workers/turn-stops/auth-challenge-guard'
import { issueM3Grant } from '../../dispatch/m3-capability-grant-store'

export type SecurityApprovalActivation =
  | { kind: 'none' }
  | { kind: 'capability_bundle_apply'; botId: string }
  | { kind: 'standing_program_activate'; programId: string }
  | { kind: 'auth_challenge_resume'; askId: string; leaseEpoch: number }
  | { kind: 'm3_action_grant'; grantToken: string }
  | {
      kind: 'skill_script_promotion'
      targetRefId: string
      slug?: string
      vaultSkillDir?: string
      checkScriptPath?: string | null
    }

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const strings = value.filter((entry): entry is string => typeof entry === 'string')
  return strings.length > 0 ? strings : undefined
}

function parseGrantMode(value: unknown): M3GrantMode {
  return value === 'bounded_ui_lease' ? 'bounded_ui_lease' : 'single_api'
}

function parseFinalCommitGate(value: unknown): M3FinalCommitGate {
  return value === 'bounded_lease_only' ? 'bounded_lease_only' : 'checkout_handoff_to_human'
}

function parseScriptLanguage(value: unknown): CheckScriptLanguage {
  if (value === 'powershell' || value === 'sh') {
    return value
  }
  return 'node'
}

function parseSkillVaultInstallPayload(
  card: Record<string, unknown>,
  fallbackSlug: string
): ApprovedSkillVaultInstallPayload | null {
  const slug = typeof card.slug === 'string' && card.slug.trim() ? card.slug.trim() : fallbackSlug
  const checkScriptContent =
    typeof card.checkScriptContent === 'string' ? card.checkScriptContent : null
  if (!checkScriptContent) {
    return null
  }
  return {
    slug,
    trigger: typeof card.trigger === 'string' ? card.trigger : `Workflow ${slug}`,
    roles: parseStringArray(card.roles) ?? ['worker'],
    stepsMd: typeof card.stepsMd === 'string' ? card.stepsMd : '',
    scriptLanguage: parseScriptLanguage(card.scriptLanguage),
    checkScriptContent
  }
}

export function activateTransactionalApprovalKind(input: {
  db: OrchestrationDb
  approvalId: string
  kind: SecurityApprovalKind
  targetRefId: string
  card: Record<string, unknown>
  approvedByPrincipal: string
  resumeTurnId?: string
  now: number
}): SecurityApprovalActivation {
  if (input.kind === 'm3_action_grant') {
    if (input.card.kind === 'auth_challenge_resume') {
      const askId = typeof input.card.askId === 'string' ? input.card.askId : input.targetRefId
      const resumed = resumeLeaseAfterAuthChallenge(input.db, {
        askId,
        newTurnId: input.resumeTurnId ?? `resume_${input.now}`,
        now: input.now
      })
      return { kind: 'auth_challenge_resume', askId, leaseEpoch: resumed.leaseEpoch }
    }
    const grant = issueM3Grant(input.db, {
      approvalId: input.approvalId,
      grantMode: parseGrantMode(input.card.grantMode),
      dispatchId:
        typeof input.card.dispatchId === 'string' ? input.card.dispatchId : input.targetRefId,
      askId: typeof input.card.askId === 'string' ? input.card.askId : input.targetRefId,
      targetBot: typeof input.card.targetBot === 'string' ? input.card.targetBot : 'unknown-bot',
      canonicalParams: 'canonicalParams' in input.card ? input.card.canonicalParams : input.card,
      actionSummary:
        typeof input.card.actionSummary === 'string'
          ? input.card.actionSummary
          : 'Approved M3 capability grant',
      approvedByPrincipal: input.approvedByPrincipal,
      allowedResourceKey:
        typeof input.card.allowedResourceKey === 'string' ? input.card.allowedResourceKey : null,
      allowedOrigins: parseStringArray(input.card.allowedOrigins),
      allowedActionClasses: parseStringArray(input.card.allowedActionClasses),
      maxWriteOps: typeof input.card.maxWriteOps === 'number' ? input.card.maxWriteOps : 1,
      finalCommitGate: parseFinalCommitGate(input.card.finalCommitGate),
      now: input.now
    })
    return { kind: 'm3_action_grant', grantToken: grant.grantToken }
  }
  if (input.kind === 'skill_script_promotion') {
    return { kind: 'skill_script_promotion', targetRefId: input.targetRefId }
  }
  return { kind: 'none' }
}

export async function activateAsyncApprovalKind(input: {
  db: OrchestrationDb
  approvalId: string
  approvalKind: 'capability_bundle_apply' | 'standing_program_activate' | 'skill_script_promotion'
  targetRefId: string
  card: Record<string, unknown>
  approvedByPrincipal: string
  now: number
  userDataPath?: string
  homeDir?: string
  memoryRoot?: string
}): Promise<SecurityApprovalActivation> {
  const storeOptions = {
    now: () => input.now,
    ...(input.userDataPath ? { userDataPath: input.userDataPath } : {}),
    ...(input.homeDir ? { homeDir: input.homeDir } : {})
  }
  if (input.approvalKind === 'capability_bundle_apply') {
    const activated = await new BotCapabilityBundleStore(
      input.db,
      storeOptions
    ).activateApprovedBundle({
      approvalId: input.approvalId,
      approvedByPrincipal: input.approvedByPrincipal
    })
    return { kind: 'capability_bundle_apply', botId: activated.botId }
  }
  if (input.approvalKind === 'standing_program_activate') {
    const activated = await new StandingProgramStore(
      input.db,
      storeOptions
    ).activateApprovedProgram({ approvalId: input.approvalId })
    return { kind: 'standing_program_activate', programId: activated.manifest.programId }
  }

  const hasDirectSource =
    (typeof input.card.sourceDir === 'string' && input.card.sourceDir.trim().length > 0) ||
    (typeof input.card.skillMarkdown === 'string' && input.card.skillMarkdown.trim().length > 0)
  const workflowPayload = hasDirectSource
    ? null
    : parseSkillVaultInstallPayload(input.card, input.targetRefId)
  if (workflowPayload) {
    const installed = await installApprovedWorkflowSkillToVault(workflowPayload, {
      userDataPath: input.userDataPath,
      memoryRoot: input.memoryRoot
    })
    return {
      kind: 'skill_script_promotion',
      targetRefId: input.targetRefId,
      slug: installed.slug,
      vaultSkillDir: installed.skillDir,
      checkScriptPath: installed.checkScriptPath
    }
  }
  const slug =
    typeof input.card.slug === 'string' && input.card.slug.trim()
      ? input.card.slug.trim()
      : input.targetRefId
  const promoted = await promoteApprovedSkillScript({
    slug,
    sourceDir: typeof input.card.sourceDir === 'string' ? input.card.sourceDir : undefined,
    skillMarkdown:
      typeof input.card.skillMarkdown === 'string' ? input.card.skillMarkdown : undefined,
    checkScriptPath:
      typeof input.card.checkScriptPath === 'string' ? input.card.checkScriptPath : undefined,
    checkScriptName:
      typeof input.card.checkScriptName === 'string' ? input.card.checkScriptName : undefined,
    checkScriptContent:
      typeof input.card.checkScriptContent === 'string' ? input.card.checkScriptContent : undefined,
    interpreter: typeof input.card.interpreter === 'string' ? input.card.interpreter : undefined,
    ...(input.userDataPath ? { userDataPath: input.userDataPath } : {})
  })
  return {
    kind: 'skill_script_promotion',
    targetRefId: input.targetRefId,
    slug: promoted.slug,
    vaultSkillDir: promoted.vaultSkillDir,
    checkScriptPath: promoted.checkScriptPath
  }
}
