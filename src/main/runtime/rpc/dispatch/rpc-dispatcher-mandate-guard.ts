// RpcDispatcher & connector entrypoints into Scheme B mandate gateway (SRC-14).
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { hasIssuedCallerTokenForSession } from './caller-session-token-registry'
import { enforceMandateGateway } from './mandate-gateway-guard'
import {
  isBotShareHumanUiChatReadMethod,
  isDirectExternalConnectorWrite,
  isWriteRpcMethod
} from './mandate-rpc-policy'
import {
  findNonTerminalLeaseAskId,
  hasCrossBotTargetForBotShare,
  hasSqliteDb,
  readParamString,
  resolveBotIdForSession,
  resolveGuardOrchestrationDb,
  resolveMandateRequestTarget,
  type GuardableRuntime,
  type ResolvedMandateRequestTarget,
  type RpcDispatcherMandateMeta
} from './rpc-mandate-request-target'

export type { RpcDispatcherMandateMeta } from './rpc-mandate-request-target'

/**
 * Transport-proven human UI callers (never CLI, paired CLI agent, or plugins) never hold
 * ORCA_SESSION_CALLER_TOKEN. Host human UI callers (desktop, paired desktop/phone) are exempt
 * from bot caller-token fencing and bot mandate caps when no token/compat/M3/orchestration
 * identity is attached; human `bot-share` UI callers are exempt ONLY for strictly read-only
 * shared chat-viewing RPCs (without `targetResourceKey` and never targeting another bot), while
 * write/mutation RPCs and cross-bot targets stay fenced.
 */
function isExemptHumanUiCaller(
  runtime: GuardableRuntime,
  method: string,
  target: Pick<
    ResolvedMandateRequestTarget,
    | 'callerToken'
    | 'callerSessionId'
    | 'compatAgentSessionId'
    | 'paramBotId'
    | 'scopeBotId'
    | 'm3GrantToken'
    | 'targetResourceKey'
  >,
  sessionHasIssuedToken: boolean,
  meta?: RpcDispatcherMandateMeta
): boolean {
  if (
    target.callerToken ||
    target.compatAgentSessionId ||
    target.m3GrantToken ||
    meta?.caller !== undefined
  ) {
    return false
  }
  if (!isPersonRpcCaller({ caller: meta?.transportCaller, plugin: meta?.plugin })) {
    return false
  }
  if (meta?.callerScope?.kind === 'bot-share') {
    return (
      !target.targetResourceKey &&
      isBotShareHumanUiChatReadMethod(method) &&
      !hasCrossBotTargetForBotShare(runtime, target, sessionHasIssuedToken)
    )
  }
  return true
}

function resolveActiveBundledBotId(
  db: OrchestrationDb,
  primaryBotId: string | null,
  scopeBotId: string | null
): string | null {
  const store = new BotCapabilityBundleStore(db)
  if (primaryBotId && store.getActiveBundle(primaryBotId) !== null) {
    return primaryBotId
  }
  if (scopeBotId && scopeBotId !== primaryBotId && store.getActiveBundle(scopeBotId) !== null) {
    return scopeBotId
  }
  return null
}

function shouldEnforceBundledBotMandate(
  method: string,
  params: unknown,
  target: Pick<ResolvedMandateRequestTarget, 'targetResourceKey' | 'm3GrantToken'>
): boolean {
  return (
    isDirectExternalConnectorWrite(method, params) ||
    isWriteRpcMethod(method, params) ||
    Boolean(target.targetResourceKey) ||
    Boolean(target.m3GrantToken)
  )
}

/**
 * Non-bypassable RpcDispatcher admission guard:
 * - Reads `sessionCallerToken` from the RPC request envelope (never stripped by Zod param parsing).
 * - Fails closed when an agent/bot session has an issued caller token or active/paused lease
 *   even if the caller omits or strips the caller token.
 * - Enforces direct connector write blocks and M1/M3 rules for harness-bundled bots (including
 *   non-leased primary router bots and bot-share callers).
 */
export function enforceRpcDispatcherMandateGateway(
  runtime: GuardableRuntime,
  method: string,
  params: unknown,
  meta?: RpcDispatcherMandateMeta
): void {
  if (typeof runtime.getOrchestrationDb !== 'function') {
    return
  }
  const target = resolveMandateRequestTarget(params, meta)
  const sessionHasIssuedToken = hasIssuedCallerTokenForSession(target.callerSessionId)
  if (isExemptHumanUiCaller(runtime, method, target, sessionHasIssuedToken, meta)) {
    return
  }
  if (!target.callerToken && !target.callerSessionId && !target.paramBotId && !target.scopeBotId) {
    return
  }

  const db = resolveGuardOrchestrationDb(
    runtime,
    Boolean(target.callerToken) || sessionHasIssuedToken
  )
  if (!hasSqliteDb(db)) {
    return
  }

  const botId = resolveBotIdForSession(runtime, target.callerSessionId, params, target.scopeBotId)
  if (target.callerToken) {
    enforceMandateGateway({
      db,
      method,
      params,
      botId,
      targetResourceKey: target.targetResourceKey,
      currentOrigin: target.currentOrigin,
      m3GrantToken: target.m3GrantToken,
      actionClass: target.actionClass,
      callerFencing: { callerToken: target.callerToken, requireCallerToken: true }
    })
    return
  }

  const activeLeaseAskId = target.callerSessionId
    ? findNonTerminalLeaseAskId(db, target.callerSessionId)
    : null

  if (sessionHasIssuedToken || activeLeaseAskId) {
    enforceMandateGateway({
      db,
      method,
      params,
      botId,
      targetResourceKey: target.targetResourceKey,
      currentOrigin: target.currentOrigin,
      m3GrantToken: target.m3GrantToken,
      actionClass: target.actionClass,
      callerFencing: {
        callerToken: null,
        askId: activeLeaseAskId,
        requireCallerToken: true
      }
    })
    return
  }

  const bundledBotId = resolveActiveBundledBotId(db, botId, target.scopeBotId)
  if (!bundledBotId) {
    return
  }
  if (shouldEnforceBundledBotMandate(method, params, target)) {
    enforceMandateGateway({
      db,
      method,
      params,
      botId: bundledBotId,
      targetResourceKey: target.targetResourceKey,
      currentOrigin: target.currentOrigin,
      m3GrantToken: target.m3GrantToken,
      actionClass: target.actionClass
    })
  }
}

/** Guards direct external write verbs in connector.act and connector.postOwner for leased or harness-bundled bot sessions. */
export function enforceActiveLeaseConnectorWriteGuard(
  runtime: GuardableRuntime,
  sessionId: string,
  botId: string,
  params: unknown,
  method = 'connector.act',
  callerToken?: string | null
): void {
  if (!isDirectExternalConnectorWrite(method, params) || !runtime.getOrchestrationDb) {
    return
  }
  const db = runtime.getOrchestrationDb()
  if (!hasSqliteDb(db)) {
    return
  }
  const activeAskId = sessionId ? findNonTerminalLeaseAskId(db, sessionId) : null
  const hasToken = hasIssuedCallerTokenForSession(sessionId)
  const hasBundle = new BotCapabilityBundleStore(db).getActiveBundle(botId) !== null
  if (!activeAskId && !hasToken && !hasBundle && !callerToken) {
    return
  }
  enforceMandateGateway({
    db,
    method,
    params,
    botId,
    m3GrantToken: readParamString(params, 'm3GrantToken'),
    callerFencing:
      activeAskId || hasToken || callerToken
        ? {
            callerToken: callerToken ?? null,
            askId: activeAskId,
            requireCallerToken: Boolean(hasToken || callerToken)
          }
        : undefined
  })
}
