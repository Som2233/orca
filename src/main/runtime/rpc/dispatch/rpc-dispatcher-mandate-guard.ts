// RpcDispatcher & connector entrypoints into Scheme B mandate gateway (SRC-14).
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { isPersonRpcCaller, type RpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcRequest } from '../core'
import {
  hasIssuedCallerTokenForSession,
  ORCA_SESSION_CALLER_TOKEN_ENV
} from './caller-session-token-registry'
import { enforceMandateGateway } from './mandate-gateway-guard'
import {
  isBotShareHumanUiChatReadMethod,
  isDirectExternalConnectorWrite,
  isWriteRpcMethod
} from './mandate-rpc-policy'

type GuardableRuntime = {
  getOrchestrationDb?: () => OrchestrationDb
  getOrchestrationDbForReceipts?: () => OrchestrationDb
  getExistingOrchestrationDbForReceipts?: () => OrchestrationDb | null
  bots?: Parameters<typeof botOfSession>[0] & { enabled?: () => boolean }
}

export type RpcDispatcherMandateMeta = {
  request?: Pick<RpcRequest, 'sessionCallerToken' | 'orchestrationCompatibilityEvidence'>
  caller?: OrchestrationEntryCaller
  callerScope?: RpcCallerScope
  transportCaller?: RpcCallerIdentity
  plugin?: unknown
}

type ResolvedMandateRequestTarget = {
  callerToken: string | null
  callerSessionId: string | null
  compatAgentSessionId: string | null
  paramBotId: string | null
  scopeBotId: string | null
  m3GrantToken: string | null
  targetResourceKey: string | null
  currentOrigin: string | null
  actionClass: string | null
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function readParamString(params: unknown, key: string): string | null {
  if (typeof params !== 'object' || params === null || !(key in params)) {
    return null
  }
  return readNonEmptyString(Reflect.get(params, key))
}

function resolveScopeBotId(callerScope: RpcCallerScope | undefined): string | null {
  return callerScope?.kind === 'bot-share' ? readNonEmptyString(callerScope.botId) : null
}

function resolveBotIdForSession(
  runtime: GuardableRuntime,
  sessionId: string | null,
  params: unknown,
  scopeBotId: string | null
): string | null {
  if (sessionId && runtime.bots && runtime.bots.enabled?.() !== false) {
    const bot = botOfSession(runtime.bots, sessionId)
    if (bot) {
      return bot.id
    }
  }
  return readParamString(params, 'botId') ?? scopeBotId
}

function resolveMandateRequestTarget(
  params: unknown,
  meta?: RpcDispatcherMandateMeta
): ResolvedMandateRequestTarget {
  const envelopeToken = readNonEmptyString(meta?.request?.sessionCallerToken)
  const callerToken = envelopeToken ?? readParamString(params, ORCA_SESSION_CALLER_TOKEN_ENV)
  const sessionFromCaller = sessionCallerOf(meta?.caller)
  const compatAgentSessionId = readNonEmptyString(
    meta?.request?.orchestrationCompatibilityEvidence?.agentSessionId
  )
  const callerSessionId =
    sessionFromCaller?.orcaSessionId ??
    sessionFromCaller?.sessionId ??
    compatAgentSessionId ??
    readParamString(params, 'sessionId')
  const targetResourceKey =
    readParamString(params, 'resourceKey') ??
    readParamString(params, 'surfaceLockKey') ??
    readParamString(params, 'profile')

  return {
    callerToken,
    callerSessionId,
    compatAgentSessionId,
    paramBotId: readParamString(params, 'botId'),
    scopeBotId: resolveScopeBotId(meta?.callerScope),
    m3GrantToken: readParamString(params, 'm3GrantToken'),
    targetResourceKey,
    currentOrigin: readParamString(params, 'url'),
    actionClass: readParamString(params, 'actionClass')
  }
}

/**
 * Transport-proven human UI callers (never CLI, paired CLI agent, or plugins) never hold
 * ORCA_SESSION_CALLER_TOKEN. Host human UI callers (desktop, paired desktop/phone) are exempt
 * from bot caller-token fencing and bot mandate caps when no token/compat/M3/orchestration
 * identity is attached; human `bot-share` UI callers are exempt ONLY for strictly read-only
 * shared chat-viewing RPCs (without `targetResourceKey`), while write/mutation RPCs stay fenced.
 */
function isExemptHumanUiCaller(
  method: string,
  target: Pick<
    ResolvedMandateRequestTarget,
    'callerToken' | 'compatAgentSessionId' | 'm3GrantToken' | 'targetResourceKey'
  >,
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
    return !target.targetResourceKey && isBotShareHumanUiChatReadMethod(method)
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

function hasSqliteDb(db: OrchestrationDb | null | undefined): db is OrchestrationDb {
  return Boolean(db && db.db && typeof db.db.prepare === 'function')
}

function resolveGuardOrchestrationDb(
  runtime: GuardableRuntime,
  requireDb: boolean
): OrchestrationDb | null {
  if (
    Object.hasOwn(runtime, 'getOrchestrationDb') &&
    typeof runtime.getOrchestrationDb === 'function'
  ) {
    return runtime.getOrchestrationDb()
  }
  if (!requireDb && typeof runtime.getExistingOrchestrationDbForReceipts === 'function') {
    return runtime.getExistingOrchestrationDbForReceipts()
  }
  if (typeof runtime.getOrchestrationDbForReceipts === 'function') {
    return runtime.getOrchestrationDbForReceipts()
  }
  return typeof runtime.getOrchestrationDb === 'function' ? runtime.getOrchestrationDb() : null
}

function findNonTerminalLeaseAskId(db: OrchestrationDb, sessionId: string): string | null {
  const row = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ?
         AND state IN ('active', 'nudged', 'paused_auth_challenge', 'escalated')
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(sessionId)
  return row && typeof row.ask_id === 'string' ? row.ask_id : null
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
  if (isExemptHumanUiCaller(method, target, meta)) {
    return
  }
  if (!target.callerToken && !target.callerSessionId && !target.paramBotId && !target.scopeBotId) {
    return
  }

  const sessionHasIssuedToken = hasIssuedCallerTokenForSession(target.callerSessionId)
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
