import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export type SecurityApprovalKind =
  | 'capability_bundle_apply'
  | 'm3_action_grant'
  | 'skill_script_promotion'
  | 'standing_program_activate'

export type SecurityApprovalRow = {
  approval_id: string
  approval_kind: SecurityApprovalKind
  target_ref_id: string
  payload_digest: string
  decision_card_json: string
  status: string
  decided_by_caller_kind: string | null
  expires_at: number
}

const VALID_SECURITY_APPROVAL_KINDS = new Set<string>([
  'capability_bundle_apply',
  'm3_action_grant',
  'skill_script_promotion',
  'standing_program_activate'
])

function isSecurityApprovalKind(value: unknown): value is SecurityApprovalKind {
  return typeof value === 'string' && VALID_SECURITY_APPROVAL_KINDS.has(value)
}

function parseSecurityApprovalRow(raw: unknown): SecurityApprovalRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const row = Object.fromEntries(Object.entries(raw))
  if (
    typeof row.approval_id !== 'string' ||
    !isSecurityApprovalKind(row.approval_kind) ||
    typeof row.target_ref_id !== 'string' ||
    typeof row.payload_digest !== 'string' ||
    typeof row.decision_card_json !== 'string' ||
    typeof row.status !== 'string' ||
    typeof row.expires_at !== 'number'
  ) {
    return null
  }
  return {
    approval_id: row.approval_id,
    approval_kind: row.approval_kind,
    target_ref_id: row.target_ref_id,
    payload_digest: row.payload_digest,
    decision_card_json: row.decision_card_json,
    status: row.status,
    decided_by_caller_kind:
      typeof row.decided_by_caller_kind === 'string' ? row.decided_by_caller_kind : null,
    expires_at: row.expires_at
  }
}

export function readSecurityApprovalRow(
  orchestrationDb: OrchestrationDb,
  approvalId: string,
  expectedKind: SecurityApprovalKind
): SecurityApprovalRow {
  const raw = orchestrationDb.db
    .prepare(
      `SELECT approval_id, approval_kind, target_ref_id, payload_digest, decision_card_json,
              status, decided_by_caller_kind, expires_at
       FROM security_approval_requests
       WHERE approval_id = ?`
    )
    .get(approvalId)
  const row = parseSecurityApprovalRow(raw)
  if (!row || row.approval_kind !== expectedKind) {
    throw new OrchestrationError(
      'approval_not_found',
      `Security approval request ${approvalId} was not found.`
    )
  }
  return row
}

export function assertSecurityApprovalApproved(
  row: SecurityApprovalRow,
  nowMs: number,
  expectedDigest: string
): void {
  if (row.status !== 'approved') {
    throw new OrchestrationError(
      'approval_required',
      `Security approval request ${row.approval_id} is ${row.status}, not approved.`
    )
  }
  if (row.decided_by_caller_kind !== 'desktop' && row.decided_by_caller_kind !== 'host_own_phone') {
    throw new OrchestrationError(
      'approval_caller_forbidden',
      'Activation requires desktop or host-own-phone owner approval.'
    )
  }
  if (row.expires_at < nowMs) {
    throw new OrchestrationError(
      'approval_expired',
      `Security approval request ${row.approval_id} has expired.`
    )
  }
  if (expectedDigest !== row.payload_digest) {
    throw new OrchestrationError(
      'approval_digest_mismatch',
      'Payload digest does not match the approved security request.'
    )
  }
}

export function insertPendingSecurityApproval(
  orchestrationDb: OrchestrationDb,
  input: {
    approvalId: string
    approvalKind: SecurityApprovalKind
    targetRefId: string
    payloadDigest: string
    decisionCardJson: string
    originSessionId?: string | null
    originMessageId?: string | null
    expiresAt: number
    createdAt: number
  }
): void {
  orchestrationDb.db
    .prepare(
      `INSERT INTO security_approval_requests (
         approval_id, approval_kind, target_ref_id, payload_digest, decision_card_json,
         mirror_to_external_im, origin_session_id, origin_message_id, status,
         decided_by_caller_kind, decided_at, expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'pending', NULL, NULL, ?, ?)`
    )
    .run(
      input.approvalId,
      input.approvalKind,
      input.targetRefId,
      input.payloadDigest,
      input.decisionCardJson,
      input.originSessionId ?? null,
      input.originMessageId ?? null,
      input.expiresAt,
      input.createdAt
    )
}
