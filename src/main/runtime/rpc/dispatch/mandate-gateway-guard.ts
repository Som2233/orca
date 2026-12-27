// Unified Scheme B adaptive security gateway for RPC, connectors, and M3 grants (SRC-14).
import type { BotCapabilityMandateTier } from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  ORCA_SESSION_CALLER_TOKEN_ENV,
  verifyCallerFencingAgainstLease,
  type CallerFencingVerificationInput,
  type VerifiedCallerLeaseContext
} from './caller-session-token-registry'
import { consumeM3ApiOrUiStep } from './m3-capability-grant-store'
import { recordRuntimeRpcActivity } from '../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import {
  HIGH_IMPACT_M3_METHODS,
  isDirectExternalConnectorWrite,
  isM3TwoPhaseGrantEnabled,
  isWriteRpcMethod,
  resolveMandateGatewayMode,
  type MandateGatewayMode
} from './mandate-rpc-policy'

export {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken,
  ORCA_SESSION_CALLER_TOKEN_ENV,
  resolveRpcCallerActiveTurn,
  resolveSessionCallerToken,
  revokeCallerTokensForSession,
  revokeSessionCallerToken,
  verifyCallerFencingAgainstLease
} from './caller-session-token-registry'
export {
  consumeM3ApiOrUiStep,
  getM3Grant,
  issueM3Grant,
  type ConsumeM3StepInput,
  type ConsumeM3StepResult,
  type IssueM3GrantInput,
  type M3CapabilityGrantRecord
} from './m3-capability-grant-store'
export {
  isDirectExternalConnectorWrite,
  isM3TwoPhaseGrantEnabled,
  isWriteRpcMethod,
  resolveMandateGatewayMode,
  type MandateGatewayMode
} from './mandate-rpc-policy'

export type EnforceMandateGatewayInput = {
  db: OrchestrationDb
  method: string
  params: unknown
  botId?: string | null
  mandateTier?: BotCapabilityMandateTier | null
  targetResourceKey?: string | null
  currentOrigin?: string | null
  actionClass?: string | null
  m3GrantToken?: string | null
  requireM3Grant?: boolean
  callerFencing?: CallerFencingVerificationInput
  env?: NodeJS.ProcessEnv
  now?: number
  onAuditViolation?: (violation: { code: string; message: string; method: string }) => void
}

export type MandateGatewayDecision = {
  allowed: boolean
  mode: MandateGatewayMode
  auditedViolation: { code: string; message: string } | null
  verifiedContext: VerifiedCallerLeaseContext | null
}

function handleViolation(
  mode: MandateGatewayMode,
  method: string,
  error: OrchestrationError,
  onAuditViolation?: EnforceMandateGatewayInput['onAuditViolation']
): MandateGatewayDecision {
  if (mode === 'audit_only') {
    onAuditViolation?.({ code: error.code, message: error.message, method })
    return {
      allowed: true,
      mode,
      auditedViolation: { code: error.code, message: error.message },
      verifiedContext: null
    }
  }
  throw error
}

function parseMandateTier(value: unknown): BotCapabilityMandateTier | null {
  if (
    value === 'M1_READ_AND_REPORT' ||
    value === 'M2_REVERSIBLE_ROUTINE' ||
    value === 'M3_HIGH_IMPACT_GATED'
  ) {
    return value
  }
  return null
}

function resolveEffectiveMandateTier(
  db: OrchestrationDb,
  input: EnforceMandateGatewayInput,
  verified: VerifiedCallerLeaseContext
): BotCapabilityMandateTier | null {
  if (input.mandateTier) {
    return input.mandateTier
  }
  const dispatchId = verified.lease?.dispatchId ?? verified.binding?.dispatchId ?? null
  if (dispatchId) {
    const row = db.db
      .prepare(
        `SELECT t.mandate_tier FROM dispatch_contexts d
         JOIN tasks t ON t.id = d.task_id
         WHERE d.id = ?`
      )
      .get(dispatchId)
    const parsed = parseMandateTier(row?.mandate_tier)
    if (parsed) {
      return parsed
    }
  }
  const botId = input.botId ?? verified.lease?.targetBot ?? verified.binding?.botId ?? null
  if (botId) {
    const bundle = new BotCapabilityBundleStore(db).getActiveBundle(botId)
    if (bundle) {
      return bundle.policyAndProbes.maxMandateTier
    }
  }
  return null
}

function enforceM3GrantStep(
  input: EnforceMandateGatewayInput,
  mode: MandateGatewayMode,
  context: {
    dispatchId: string
    botId: string
    resourceKey: string | null
  }
): MandateGatewayDecision | null {
  const needsM3 =
    input.requireM3Grant === true ||
    HIGH_IMPACT_M3_METHODS.has(input.method) ||
    Boolean(input.m3GrantToken)
  if (!needsM3 || !isM3TwoPhaseGrantEnabled(input.env)) {
    return null
  }
  const grantToken = input.m3GrantToken?.trim()
  if (!grantToken) {
    return handleViolation(
      mode,
      input.method,
      new OrchestrationError(
        'm3_token_required',
        `RPC "${input.method}" requires an approved M3 capability grant token.`
      ),
      input.onAuditViolation
    )
  }
  try {
    consumeM3ApiOrUiStep(input.db, {
      grantToken,
      dispatchId: context.dispatchId,
      targetBot: context.botId,
      canonicalParams: input.params,
      resourceKey: context.resourceKey,
      currentOrigin: input.currentOrigin,
      actionClass: input.actionClass,
      now: input.now
    })
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return handleViolation(mode, input.method, error, input.onAuditViolation)
    }
    throw error
  }
  return null
}

/**
 * Enforces Scheme B mandate gateway: caller token fencing, single-lease resource isolation,
 * direct connector write block, M1 zero-write block, and M3 2PC grant consumption.
 */
export function enforceMandateGateway(input: EnforceMandateGatewayInput): MandateGatewayDecision {
  const mode = resolveMandateGatewayMode(input.env)
  if (mode === 'off') {
    return { allowed: true, mode, auditedViolation: null, verifiedContext: null }
  }

  let verified: VerifiedCallerLeaseContext
  try {
    verified = verifyCallerFencingAgainstLease(input.db, input.callerFencing ?? {})
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return handleViolation(mode, input.method, error, input.onAuditViolation)
    }
    throw error
  }

  const lease = verified.lease
  if (lease || verified.binding?.orcaSessionId) {
    recordRuntimeRpcActivity(input.db, {
      askId: lease?.askId ?? null,
      orcaSessionId: verified.binding?.orcaSessionId ?? null
    })
  }
  const targetResourceKey = input.targetResourceKey?.trim() || null
  if (targetResourceKey && lease?.surfaceLockKey !== targetResourceKey) {
    return handleViolation(
      mode,
      input.method,
      new OrchestrationError(
        'resource_not_leased',
        `Resource "${targetResourceKey}" is not leased by this dispatch (active lease: ${lease?.surfaceLockKey ?? 'none'}).`
      ),
      input.onAuditViolation
    )
  }

  const mandateTier = resolveEffectiveMandateTier(input.db, input, verified)
  const botId = input.botId ?? lease?.targetBot ?? verified.binding?.botId ?? null
  const activeBundle = botId ? new BotCapabilityBundleStore(input.db).getActiveBundle(botId) : null

  if (isDirectExternalConnectorWrite(input.method, input.params) && !input.m3GrantToken) {
    return handleViolation(
      mode,
      input.method,
      new OrchestrationError(
        'direct_connector_write_forbidden',
        `Direct external write RPC "${input.method}" is forbidden without an approved Outbox/M3 grant.`
      ),
      input.onAuditViolation
    )
  }

  if (
    mandateTier === 'M1_READ_AND_REPORT' &&
    isWriteRpcMethod(input.method, input.params) &&
    !activeBundle?.policyAndProbes.m1AllowedRpcMethods.includes(input.method)
  ) {
    return handleViolation(
      mode,
      input.method,
      new OrchestrationError(
        'mandate_denied',
        `RPC "${input.method}" is denied under M1_READ_AND_REPORT read-only mandate.`
      ),
      input.onAuditViolation
    )
  }

  const m3Decision = enforceM3GrantStep(input, mode, {
    dispatchId: lease?.dispatchId ?? verified.binding?.dispatchId ?? '',
    botId: botId ?? '',
    resourceKey: targetResourceKey ?? lease?.surfaceLockKey ?? null
  })
  if (m3Decision) {
    return m3Decision
  }

  return { allowed: true, mode, auditedViolation: null, verifiedContext: verified }
}

/** Guards RpcDispatcher unary calls carrying an explicit ORCA_SESSION_CALLER_TOKEN. */
export function enforceRpcDispatcherMandateGateway(
  runtime: { getOrchestrationDb?: () => OrchestrationDb },
  method: string,
  params: unknown
): void {
  const tokenField =
    typeof params === 'object' && params !== null && ORCA_SESSION_CALLER_TOKEN_ENV in params
      ? Reflect.get(params, ORCA_SESSION_CALLER_TOKEN_ENV)
      : undefined
  const callerToken = typeof tokenField === 'string' ? tokenField : undefined
  if (callerToken && typeof runtime.getOrchestrationDb === 'function') {
    enforceMandateGateway({
      db: runtime.getOrchestrationDb(),
      method,
      params,
      callerFencing: { callerToken, requireCallerToken: true }
    })
  }
}

/** Guards direct external write verbs in connector.act whenever the calling session holds an active lease. */
export function enforceActiveLeaseConnectorWriteGuard(
  runtime: { getOrchestrationDb?: () => OrchestrationDb },
  sessionId: string,
  botId: string,
  params: unknown
): void {
  if (!isDirectExternalConnectorWrite('connector.act', params) || !runtime.getOrchestrationDb) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const activeLease = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ? AND state IN ('active','nudged') LIMIT 1`
    )
    .get(sessionId)
  if (activeLease && typeof activeLease.ask_id === 'string') {
    enforceMandateGateway({
      db,
      method: 'connector.act',
      params,
      botId,
      callerFencing: { askId: activeLease.ask_id }
    })
  }
}
