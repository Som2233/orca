// Transport-isolated security_approval_requests decision & m-03 live activation handlers (SRC-24 + m-03).
import type { M3FinalCommitGate, M3GrantMode } from '#shared/programs/standing-program-types'
import type { HarnessApprovalsDecideInput } from '#shared/rpc-contract/harness-params'
import { BotCapabilityBundleStore } from '../../../../bot-capabilities/bot-capability-bundle-store'
import { promoteApprovedSkillScript } from '../../../../bot-capabilities/skill-script-promotion'
import type { SecurityApprovalKind } from '../../../../bot-capabilities/security-approval-verification'
import { StandingProgramStore } from '../../../../bots/standing-program-store'
import {
  installApprovedWorkflowSkillToVault,
  type ApprovedSkillVaultInstallPayload,
  type CheckScriptLanguage
} from '../../../../memory/workflow-skill-exporter'
import { runLifecycleWriteTransaction } from '../../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { resumeLeaseAfterAuthChallenge } from '../../../orchestration/workers/turn-stops/auth-challenge-guard'
import { issueM3Grant } from '../../dispatch/m3-capability-grant-store'
import {
  assertHighAssuranceApprovalCaller,
  parseDecisionCardObject,
  parseSecurityApprovalKind,
  type HighAssuranceCallerKind,
  type SecurityApprovalCallerContext
} from './security-approval-caller-guard'

export {
  assertHighAssuranceApprovalCaller,
  listSecurityApprovalsRpc,
  type HighAssuranceCallerKind,
  type SecurityApprovalCallerContext,
  type SecurityApprovalListItem
} from './security-approval-caller-guard'

export type DecideSecurityApprovalResult = {
  approvalId: string
  approvalKind: SecurityApprovalKind
  targetRefId: string
  status: 'approved' | 'rejected'
  decidedByCallerKind: HighAssuranceCallerKind
  decidedAt: number
  mirrorToExternalIm: 0
  activation:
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

/**
 * Decides a security approval strictly on `security_approval_requests` (0 bot-items writes,
 * 0 external IM mirroring) and atomically executes m-03 live activation on approval.
 */
export async function decideSecurityApprovalRpc(
  db: OrchestrationDb,
  params: HarnessApprovalsDecideInput,
  context: SecurityApprovalCallerContext,
  options: { now?: () => number; userDataPath?: string; homeDir?: string; memoryRoot?: string } = {}
): Promise<DecideSecurityApprovalResult> {
  const decidedByCallerKind = assertHighAssuranceApprovalCaller(context)
  const now = (options.now ?? Date.now)()
  const approvedByPrincipal =
    decidedByCallerKind === 'desktop' ? 'orca:owner:desktop' : 'orca:owner:host_own_phone'

  const decided = runLifecycleWriteTransaction(db.db, 'decide_security_approval', () => {
    const raw = db.db
      .prepare(
        `SELECT approval_id, approval_kind, target_ref_id, payload_digest, decision_card_json,
                mirror_to_external_im, status, expires_at
         FROM security_approval_requests WHERE approval_id = ?`
      )
      .get(params.approvalId)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new OrchestrationError(
        'approval_not_found',
        `Security approval request ${params.approvalId} was not found.`
      )
    }
    const row = Object.fromEntries(Object.entries(raw))
    const kind = parseSecurityApprovalKind(row.approval_kind)
    if (!kind || typeof row.target_ref_id !== 'string') {
      throw new OrchestrationError('approval_not_found', 'Malformed security approval row.')
    }
    if (Number(row.mirror_to_external_im ?? 0) !== 0) {
      throw new OrchestrationError(
        'approval_policy_violation',
        'Security approval must never mirror to external IM.'
      )
    }
    if (row.status !== 'pending') {
      throw new OrchestrationError(
        'approval_already_decided',
        `Security approval request ${params.approvalId} is already ${String(row.status)}.`
      )
    }
    if (typeof row.expires_at === 'number' && row.expires_at < now) {
      db.db
        .prepare(`UPDATE security_approval_requests SET status = 'expired' WHERE approval_id = ?`)
        .run(params.approvalId)
      throw new OrchestrationError(
        'approval_expired',
        `Security approval request ${params.approvalId} has expired.`
      )
    }
    if (row.payload_digest !== params.payloadDigest) {
      throw new OrchestrationError(
        'approval_digest_mismatch',
        'SHA-256 payload digest mismatch (TOCTOU protection).'
      )
    }

    const nextStatus: 'approved' | 'rejected' =
      params.decision === 'approve' ? 'approved' : 'rejected'
    db.db
      .prepare(
        `UPDATE security_approval_requests
         SET status = ?, decided_by_caller_kind = ?, decided_at = ?
         WHERE approval_id = ? AND status = 'pending'`
      )
      .run(nextStatus, decidedByCallerKind, now, params.approvalId)

    const card = parseDecisionCardObject(String(row.decision_card_json ?? '{}'))
    let activation: DecideSecurityApprovalResult['activation'] = { kind: 'none' }

    if (nextStatus === 'approved') {
      if (kind === 'm3_action_grant') {
        if (card.kind === 'auth_challenge_resume') {
          const askId = typeof card.askId === 'string' ? card.askId : row.target_ref_id
          const resumed = resumeLeaseAfterAuthChallenge(db, {
            askId,
            newTurnId: params.resumeTurnId ?? `resume_${now}`,
            now
          })
          activation = { kind: 'auth_challenge_resume', askId, leaseEpoch: resumed.leaseEpoch }
        } else {
          const grant = issueM3Grant(db, {
            approvalId: params.approvalId,
            grantMode: parseGrantMode(card.grantMode),
            dispatchId: typeof card.dispatchId === 'string' ? card.dispatchId : row.target_ref_id,
            askId: typeof card.askId === 'string' ? card.askId : row.target_ref_id,
            targetBot: typeof card.targetBot === 'string' ? card.targetBot : 'unknown-bot',
            canonicalParams: 'canonicalParams' in card ? card.canonicalParams : card,
            actionSummary:
              typeof card.actionSummary === 'string'
                ? card.actionSummary
                : 'Approved M3 capability grant',
            approvedByPrincipal,
            allowedResourceKey:
              typeof card.allowedResourceKey === 'string' ? card.allowedResourceKey : null,
            allowedOrigins: parseStringArray(card.allowedOrigins),
            allowedActionClasses: parseStringArray(card.allowedActionClasses),
            maxWriteOps: typeof card.maxWriteOps === 'number' ? card.maxWriteOps : 1,
            finalCommitGate: parseFinalCommitGate(card.finalCommitGate),
            now
          })
          activation = { kind: 'm3_action_grant', grantToken: grant.grantToken }
        }
      } else if (kind === 'skill_script_promotion') {
        activation = { kind: 'skill_script_promotion', targetRefId: row.target_ref_id }
      }
    }

    return {
      approvalKind: kind,
      targetRefId: row.target_ref_id,
      status: nextStatus,
      activation,
      card
    }
  })

  let finalActivation: DecideSecurityApprovalResult['activation'] = decided.activation
  if (
    decided.status === 'approved' &&
    (decided.approvalKind === 'capability_bundle_apply' ||
      decided.approvalKind === 'standing_program_activate' ||
      decided.approvalKind === 'skill_script_promotion')
  ) {
    const storeOptions = {
      now: () => now,
      ...(options.userDataPath ? { userDataPath: options.userDataPath } : {}),
      ...(options.homeDir ? { homeDir: options.homeDir } : {})
    }
    try {
      if (decided.approvalKind === 'capability_bundle_apply') {
        const activated = await new BotCapabilityBundleStore(
          db,
          storeOptions
        ).activateApprovedBundle({ approvalId: params.approvalId, approvedByPrincipal })
        finalActivation = { kind: 'capability_bundle_apply', botId: activated.botId }
      } else if (decided.approvalKind === 'standing_program_activate') {
        const activated = await new StandingProgramStore(db, storeOptions).activateApprovedProgram({
          approvalId: params.approvalId
        })
        finalActivation = {
          kind: 'standing_program_activate',
          programId: activated.manifest.programId
        }
      } else {
        const card = decided.card
        const hasDirectSource =
          (typeof card.sourceDir === 'string' && card.sourceDir.trim().length > 0) ||
          (typeof card.skillMarkdown === 'string' && card.skillMarkdown.trim().length > 0)
        const workflowPayload = hasDirectSource
          ? null
          : parseSkillVaultInstallPayload(card, decided.targetRefId)
        if (workflowPayload) {
          const installed = await installApprovedWorkflowSkillToVault(workflowPayload, {
            userDataPath: options.userDataPath,
            memoryRoot: options.memoryRoot
          })
          finalActivation = {
            kind: 'skill_script_promotion',
            targetRefId: decided.targetRefId,
            slug: installed.slug,
            vaultSkillDir: installed.skillDir,
            checkScriptPath: installed.checkScriptPath
          }
        } else {
          const slug =
            typeof card.slug === 'string' && card.slug.trim()
              ? card.slug.trim()
              : decided.targetRefId
          const promoted = await promoteApprovedSkillScript({
            slug,
            sourceDir: typeof card.sourceDir === 'string' ? card.sourceDir : undefined,
            skillMarkdown: typeof card.skillMarkdown === 'string' ? card.skillMarkdown : undefined,
            checkScriptPath:
              typeof card.checkScriptPath === 'string' ? card.checkScriptPath : undefined,
            checkScriptName:
              typeof card.checkScriptName === 'string' ? card.checkScriptName : undefined,
            checkScriptContent:
              typeof card.checkScriptContent === 'string' ? card.checkScriptContent : undefined,
            interpreter: typeof card.interpreter === 'string' ? card.interpreter : undefined,
            ...(options.userDataPath ? { userDataPath: options.userDataPath } : {})
          })
          finalActivation = {
            kind: 'skill_script_promotion',
            targetRefId: decided.targetRefId,
            slug: promoted.slug,
            vaultSkillDir: promoted.vaultSkillDir,
            checkScriptPath: promoted.checkScriptPath
          }
        }
      }
    } catch (error) {
      // Revert approval to pending so failed async mount/mirror activation leaves no half-approved row.
      runLifecycleWriteTransaction(db.db, 'revert_failed_security_approval', () => {
        db.db
          .prepare(
            `UPDATE security_approval_requests
             SET status = 'pending', decided_by_caller_kind = NULL, decided_at = NULL
             WHERE approval_id = ? AND status = 'approved'`
          )
          .run(params.approvalId)
      })
      throw error
    }
  }

  return {
    approvalId: params.approvalId,
    approvalKind: decided.approvalKind,
    targetRefId: decided.targetRefId,
    status: decided.status,
    decidedByCallerKind,
    decidedAt: now,
    mirrorToExternalIm: 0,
    activation: finalActivation
  }
}
