// Strict transport-layer caller guard & read queries for security_approval_requests (SRC-24).
import type { HarnessApprovalsListInput } from '#shared/rpc-contract/harness-params'
import type { SecurityApprovalKind } from '../../../../bot-capabilities/security-approval-verification'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { isAgentRpcCaller, type RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'

export type HighAssuranceCallerKind = 'desktop' | 'host_own_phone'

export type SecurityApprovalCallerContext = {
  caller?: RpcCallerIdentity
  callerScope?: RpcCallerScope
  clientKind?: 'mobile' | 'runtime'
  pairedDeviceParentId?: string
  plugin?: unknown
}

export type SecurityApprovalListItem = {
  approvalId: string
  approvalKind: SecurityApprovalKind
  targetRefId: string
  payloadDigest: string
  decisionCard: Record<string, unknown>
  mirrorToExternalIm: 0
  originSessionId: string | null
  originMessageId: string | null
  status: string
  decidedByCallerKind: string | null
  decidedAt: number | null
  expiresAt: number
  createdAt: number
}

export function parseSecurityApprovalKind(value: unknown): SecurityApprovalKind | null {
  if (
    value === 'capability_bundle_apply' ||
    value === 'm3_action_grant' ||
    value === 'skill_script_promotion' ||
    value === 'standing_program_activate'
  ) {
    return value
  }
  return null
}

export function parseDecisionCardObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed))
    }
  } catch {
    // Fall back to empty object on malformed card metadata.
  }
  return {}
}

/**
 * Strict transport-layer guard: allows ONLY `caller.kind === 'desktop'` OR
 * `(isHostOwnPhone(context) && owner scope)`. Unconditionally rejects `local-cli`,
 * `bot-share`, plugins, and agent callers even if caller token env vars are stripped.
 */
export function assertHighAssuranceApprovalCaller(
  context: SecurityApprovalCallerContext
): HighAssuranceCallerKind {
  if (context.plugin !== undefined) {
    throw new OrchestrationError(
      'approval_caller_forbidden',
      'Plugins are forbidden from deciding security approval requests.'
    )
  }
  if (isAgentRpcCaller(context.caller)) {
    throw new OrchestrationError(
      'approval_caller_forbidden',
      'local-cli and agent callers are unconditionally forbidden from deciding security approvals.'
    )
  }
  const scopeKind = context.callerScope?.kind ?? 'owner'
  if (scopeKind !== 'owner') {
    throw new OrchestrationError(
      'approval_caller_forbidden',
      `Caller scope "${scopeKind}" is forbidden from deciding security approvals.`
    )
  }
  if (context.caller?.kind === 'desktop') {
    return 'desktop'
  }
  if (isHostOwnPhone(context) && scopeKind === 'owner') {
    return 'host_own_phone'
  }
  throw new OrchestrationError(
    'approval_caller_forbidden',
    'Only the local desktop window or the host-own-phone owner may decide security approvals.'
  )
}

/** Lists security approval requests strictly from `security_approval_requests` (never bot-items.sqlite). */
export function listSecurityApprovalsRpc(
  db: OrchestrationDb,
  params: HarnessApprovalsListInput | undefined
): SecurityApprovalListItem[] {
  const clauses: string[] = []
  const values: (string | number)[] = []
  if (params?.status) {
    clauses.push('status = ?')
    values.push(params.status)
  }
  if (params?.originSessionId) {
    clauses.push(
      params.includeChatless
        ? '(origin_session_id = ? OR origin_session_id IS NULL)'
        : 'origin_session_id = ?'
    )
    values.push(params.originSessionId)
  } else if (params?.includeChatless === false) {
    clauses.push('origin_session_id IS NOT NULL')
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const limit = params?.limit ?? 50
  const rawRows = db.db
    .prepare(
      `SELECT approval_id, approval_kind, target_ref_id, payload_digest, decision_card_json,
              mirror_to_external_im, origin_session_id, origin_message_id, status,
              decided_by_caller_kind, decided_at, expires_at, created_at
       FROM security_approval_requests ${where}
       ORDER BY created_at DESC, approval_id ASC LIMIT ?`
    )
    .all(...values, limit)

  return rawRows.flatMap((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return []
    }
    const row = Object.fromEntries(Object.entries(raw))
    const kind = parseSecurityApprovalKind(row.approval_kind)
    if (!kind || typeof row.approval_id !== 'string' || typeof row.target_ref_id !== 'string') {
      return []
    }
    return [
      {
        approvalId: row.approval_id,
        approvalKind: kind,
        targetRefId: row.target_ref_id,
        payloadDigest: String(row.payload_digest ?? ''),
        decisionCard: parseDecisionCardObject(String(row.decision_card_json ?? '{}')),
        mirrorToExternalIm: 0,
        originSessionId: typeof row.origin_session_id === 'string' ? row.origin_session_id : null,
        originMessageId: typeof row.origin_message_id === 'string' ? row.origin_message_id : null,
        status: String(row.status ?? 'pending'),
        decidedByCallerKind:
          typeof row.decided_by_caller_kind === 'string' ? row.decided_by_caller_kind : null,
        decidedAt: typeof row.decided_at === 'number' ? row.decided_at : null,
        expiresAt: Number(row.expires_at ?? 0),
        createdAt: Number(row.created_at ?? 0)
      }
    ]
  })
}
