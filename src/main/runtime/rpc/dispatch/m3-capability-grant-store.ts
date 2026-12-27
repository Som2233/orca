// M3 two-phase commit capability grants backed strictly by security_approval_requests (SRC-14).
import { randomBytes } from 'node:crypto'
import type { M3FinalCommitGate, M3GrantMode } from '#shared/programs/standing-program-types'
import { computeCanonicalPayloadDigest } from '../../../bot-capabilities/mount-path-policy'
import {
  assertSecurityApprovalApproved,
  readSecurityApprovalRow
} from '../../../bot-capabilities/security-approval-verification'
import { runLifecycleWriteTransaction } from '../../orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  DEFAULT_M3_GRANT_TTL_MS,
  getM3Grant,
  HUMAN_HANDOFF_ACTION_CLASSES,
  isPaymentGatewayHostname,
  normalizeOrigin,
  type M3CapabilityGrantRecord
} from './m3-capability-grant-records'

export { getM3Grant, type M3CapabilityGrantRecord } from './m3-capability-grant-records'

export type IssueM3GrantInput = {
  approvalId: string
  grantMode: M3GrantMode
  dispatchId: string
  askId: string
  targetBot: string
  canonicalParams: unknown
  actionSummary: string
  approvedByPrincipal: string
  allowedResourceKey?: string | null
  allowedOrigins?: readonly string[]
  allowedActionClasses?: readonly string[]
  maxWriteOps?: number
  finalCommitGate?: M3FinalCommitGate
  ttlMs?: number
  now?: number
}

/** Validates desktop/host-own-phone approval in security_approval_requests and issues an M3 grant. */
export function issueM3Grant(
  orchestrationDb: OrchestrationDb,
  input: IssueM3GrantInput
): M3CapabilityGrantRecord {
  const now = input.now ?? Date.now()
  const payloadDigest = computeCanonicalPayloadDigest(input.canonicalParams)
  const grantToken = `m3_${randomBytes(24).toString('base64url')}`
  const expiresAt = now + (input.ttlMs ?? DEFAULT_M3_GRANT_TTL_MS)
  const maxWriteOps = Math.max(1, input.maxWriteOps ?? 1)
  const finalCommitGate: M3FinalCommitGate = input.finalCommitGate ?? 'checkout_handoff_to_human'

  return runLifecycleWriteTransaction(orchestrationDb.db, 'issue_m3_capability_grant', () => {
    const approval = readSecurityApprovalRow(orchestrationDb, input.approvalId, 'm3_action_grant')
    assertSecurityApprovalApproved(approval, now, payloadDigest)
    orchestrationDb.db
      .prepare(
        `INSERT INTO m3_capability_grants (
           grant_token, grant_mode, dispatch_id, ask_id, target_bot, action_digest,
           allowed_resource_key, allowed_origins_json, allowed_action_classes_json,
           max_write_ops, used_write_ops, final_commit_gate, action_summary,
           approved_by_principal, issued_at, expires_at, consumed_at, revoked_reason
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, NULL)`
      )
      .run(
        grantToken,
        input.grantMode,
        input.dispatchId,
        input.askId,
        input.targetBot,
        input.grantMode === 'single_api' ? payloadDigest : null,
        input.allowedResourceKey ?? null,
        input.allowedOrigins ? JSON.stringify([...input.allowedOrigins]) : null,
        input.allowedActionClasses ? JSON.stringify([...input.allowedActionClasses]) : null,
        maxWriteOps,
        finalCommitGate,
        input.actionSummary,
        input.approvedByPrincipal,
        now,
        expiresAt
      )
    return getM3Grant(orchestrationDb, grantToken)!
  })
}

export type ConsumeM3StepInput = {
  grantToken: string
  dispatchId: string
  targetBot: string
  canonicalParams?: unknown
  resourceKey?: string | null
  currentOrigin?: string | null
  actionClass?: string | null
  now?: number
}

export type ConsumeM3StepResult = {
  grant: M3CapabilityGrantRecord
  remainingWriteOps: number
}

/** Atomically validates and consumes an M3 single_api token or bounded_ui_lease step. */
export function consumeM3ApiOrUiStep(
  orchestrationDb: OrchestrationDb,
  input: ConsumeM3StepInput
): ConsumeM3StepResult {
  const now = input.now ?? Date.now()
  const db = orchestrationDb.db
  let originEscapeError: OrchestrationError | null = null

  const result = runLifecycleWriteTransaction(db, 'consume_m3_capability_grant', () => {
    const grant = getM3Grant(orchestrationDb, input.grantToken)
    if (!grant) {
      throw new OrchestrationError('m3_token_required', 'M3 capability grant was not found.')
    }
    if (grant.revokedReason !== null) {
      throw new OrchestrationError(
        grant.revokedReason === 'origin_escape' ? 'm3_origin_escaped' : 'm3_token_required',
        `M3 capability grant was revoked (${grant.revokedReason}).`
      )
    }
    if (grant.expiresAt < now) {
      throw new OrchestrationError('m3_token_required', 'M3 capability grant has expired.')
    }
    if (grant.dispatchId !== input.dispatchId || grant.targetBot !== input.targetBot) {
      throw new OrchestrationError(
        'mandate_denied',
        'M3 capability grant does not match caller dispatch or bot identity.'
      )
    }

    const actionClass = input.actionClass?.trim().toLowerCase() ?? ''
    if (
      grant.finalCommitGate === 'checkout_handoff_to_human' &&
      actionClass &&
      HUMAN_HANDOFF_ACTION_CLASSES.has(actionClass)
    ) {
      throw new OrchestrationError(
        'm3_token_required',
        `Action "${actionClass}" requires checkout_handoff_to_human confirmation by the owner.`
      )
    }

    if (grant.grantMode === 'single_api') {
      if (grant.consumedAt !== null || grant.usedWriteOps >= grant.maxWriteOps) {
        throw new OrchestrationError(
          'm3_token_required',
          'M3 single_api capability grant has already been consumed.'
        )
      }
      const actualDigest = computeCanonicalPayloadDigest(input.canonicalParams ?? {})
      if (!grant.actionDigest || actualDigest !== grant.actionDigest) {
        throw new OrchestrationError(
          'mandate_denied',
          'M3 single_api action parameters do not match the approved action digest.'
        )
      }
      db.prepare(
        `UPDATE m3_capability_grants
         SET consumed_at = ?, used_write_ops = used_write_ops + 1
         WHERE grant_token = ? AND consumed_at IS NULL`
      ).run(now, grant.grantToken)
      const updated = getM3Grant(orchestrationDb, grant.grantToken)!
      return {
        grant: updated,
        remainingWriteOps: Math.max(0, updated.maxWriteOps - updated.usedWriteOps)
      }
    }

    if (grant.allowedResourceKey && input.resourceKey !== grant.allowedResourceKey) {
      throw new OrchestrationError(
        'resource_not_leased',
        `M3 bounded_ui_lease is bound to resource "${grant.allowedResourceKey}".`
      )
    }

    const rawOrigin = input.currentOrigin?.trim() ?? ''
    if (grant.allowedOrigins.length > 0 && !rawOrigin) {
      db.prepare(
        `UPDATE m3_capability_grants SET revoked_reason = 'origin_escape' WHERE grant_token = ?`
      ).run(grant.grantToken)
      originEscapeError = new OrchestrationError(
        'm3_origin_escaped',
        'M3 bounded_ui_lease requires currentOrigin when allowedOrigins are restricted.'
      )
      return null
    }
    if (rawOrigin) {
      const parsedOrigin = normalizeOrigin(rawOrigin)
      const allowedSet = new Set(
        grant.allowedOrigins
          .map((item) => normalizeOrigin(item)?.origin)
          .filter((value): value is string => Boolean(value))
      )
      const escapedOrigin =
        !parsedOrigin ||
        isPaymentGatewayHostname(parsedOrigin.hostname) ||
        (allowedSet.size > 0 && !allowedSet.has(parsedOrigin.origin))
      if (escapedOrigin) {
        db.prepare(
          `UPDATE m3_capability_grants SET revoked_reason = 'origin_escape' WHERE grant_token = ?`
        ).run(grant.grantToken)
        originEscapeError = new OrchestrationError(
          'm3_origin_escaped',
          `M3 bounded_ui_lease revoked due to origin escape (${rawOrigin}).`
        )
        return null
      }
    }

    if (
      actionClass &&
      grant.allowedActionClasses.length > 0 &&
      !grant.allowedActionClasses.map((v) => v.toLowerCase()).includes(actionClass)
    ) {
      throw new OrchestrationError(
        'mandate_denied',
        `Action class "${actionClass}" is outside the approved M3 bounded_ui_lease.`
      )
    }

    const updatedRows = db
      .prepare(
        `UPDATE m3_capability_grants
         SET used_write_ops = used_write_ops + 1,
             consumed_at = CASE WHEN used_write_ops + 1 >= max_write_ops THEN ? ELSE consumed_at END
         WHERE grant_token = ? AND revoked_reason IS NULL AND used_write_ops < max_write_ops`
      )
      .run(now, grant.grantToken)
    if (updatedRows.changes === 0) {
      throw new OrchestrationError(
        'm3_token_required',
        `M3 bounded_ui_lease exhausted its max_write_ops budget (${grant.maxWriteOps}).`
      )
    }
    const updated = getM3Grant(orchestrationDb, grant.grantToken)!
    return {
      grant: updated,
      remainingWriteOps: Math.max(0, updated.maxWriteOps - updated.usedWriteOps)
    }
  })

  if (originEscapeError) {
    throw originEscapeError
  }
  return result!
}
