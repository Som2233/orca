// Transport-isolated security_approval_requests decision & m-03 live activation handlers (SRC-24 + m-03).
import type { HarnessApprovalsDecideInput } from '#shared/rpc-contract/harness-params'
import type { SecurityApprovalKind } from '../../../../bot-capabilities/security-approval-verification'
import { runLifecycleWriteTransaction } from '../../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  activateAsyncApprovalKind,
  activateTransactionalApprovalKind,
  type SecurityApprovalActivation
} from './security-approval-activation'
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
  activation: SecurityApprovalActivation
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
    const activation: SecurityApprovalActivation =
      nextStatus === 'approved'
        ? activateTransactionalApprovalKind({
            db,
            approvalId: params.approvalId,
            kind,
            targetRefId: row.target_ref_id,
            card,
            approvedByPrincipal,
            resumeTurnId: params.resumeTurnId,
            now
          })
        : { kind: 'none' }

    return {
      approvalKind: kind,
      targetRefId: row.target_ref_id,
      status: nextStatus,
      activation,
      card
    }
  })

  let finalActivation: SecurityApprovalActivation = decided.activation
  if (
    decided.status === 'approved' &&
    (decided.approvalKind === 'capability_bundle_apply' ||
      decided.approvalKind === 'standing_program_activate' ||
      decided.approvalKind === 'skill_script_promotion')
  ) {
    try {
      finalActivation = await activateAsyncApprovalKind({
        db,
        approvalId: params.approvalId,
        approvalKind: decided.approvalKind,
        targetRefId: decided.targetRefId,
        card: decided.card,
        approvedByPrincipal,
        now,
        userDataPath: options.userDataPath,
        homeDir: options.homeDir,
        memoryRoot: options.memoryRoot
      })
    } catch (error) {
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
