// RpcDispatcher & connector entrypoints into Scheme B mandate gateway (SRC-14).
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  isAgentRpcCaller,
  isPersonRpcCaller,
  type RpcCallerIdentity
} from '../callers/rpc-caller-identity'
import type { RpcRequest } from '../core'
import {
  hasIssuedCallerTokenForSession,
  ORCA_SESSION_CALLER_TOKEN_ENV
} from './caller-session-token-registry'
import { enforceMandateGateway } from './mandate-gateway-guard'
import { isDirectExternalConnectorWrite, isWriteRpcMethod } from './mandate-rpc-policy'

type GuardableRuntime = {
  getOrchestrationDb?: () => OrchestrationDb
  bots?: Parameters<typeof botOfSession>[0] & { enabled?: () => boolean }
}

export type RpcDispatcherMandateMeta = {
  request?: Pick<RpcRequest, 'sessionCallerToken' | 'orchestrationCompatibilityEvidence'>
  caller?: OrchestrationEntryCaller
  transportCaller?: RpcCallerIdentity
  plugin?: unknown
}

function readParamString(params: unknown, key: string): string | null {
  if (typeof params !== 'object' || params === null || !(key in params)) {
    return null
  }
  const value = Reflect.get(params, key)
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function resolveBotIdForSession(
  runtime: GuardableRuntime,
  sessionId: string | null,
  params: unknown
): string | null {
  if (sessionId && runtime.bots && runtime.bots.enabled?.() !== false) {
    const bot = botOfSession(runtime.bots, sessionId)
    if (bot) {
      return bot.id
    }
  }
  return readParamString(params, 'botId')
}

function hasSqliteDb(db: OrchestrationDb | null | undefined): db is OrchestrationDb {
  return Boolean(db && db.db && typeof db.db.prepare === 'function')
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
 *   non-leased primary router bots).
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
  const envelopeToken =
    typeof meta?.request?.sessionCallerToken === 'string' &&
    meta.request.sessionCallerToken.trim().length > 0
      ? meta.request.sessionCallerToken.trim()
      : null
  const legacyParamToken = readParamString(params, ORCA_SESSION_CALLER_TOKEN_ENV)
  const callerToken = envelopeToken ?? legacyParamToken

  // Transport-proven human UI callers (local desktop renderer, paired desktop/phone without CLI
  // agent capability, non-plugin) are not agent subprocesses and never hold ORCA_SESSION_CALLER_TOKEN.
  // When no caller token or orchestration caller is attached, do not apply bot caller-token fencing
  // or bot mandate caps to UI requests that merely reference a bot's `sessionId` or `botId`.
  if (
    !callerToken &&
    meta?.caller === undefined &&
    isPersonRpcCaller({ caller: meta?.transportCaller, plugin: meta?.plugin })
  ) {
    return
  }

  const sessionFromCaller = sessionCallerOf(meta?.caller)
  const callerSessionId =
    sessionFromCaller?.orcaSessionId ??
    sessionFromCaller?.sessionId ??
    meta?.request?.orchestrationCompatibilityEvidence?.agentSessionId ??
    readParamString(params, 'sessionId')

  const paramBotId = readParamString(params, 'botId')
  if (!callerToken && !callerSessionId && !paramBotId) {
    return
  }

  const db = runtime.getOrchestrationDb()
  if (!hasSqliteDb(db)) {
    return
  }

  const targetResourceKey =
    readParamString(params, 'resourceKey') ??
    readParamString(params, 'surfaceLockKey') ??
    readParamString(params, 'profile')
  const currentOrigin = readParamString(params, 'url')
  const m3GrantToken = readParamString(params, 'm3GrantToken')
  const actionClass = readParamString(params, 'actionClass')

  if (callerToken) {
    enforceMandateGateway({
      db,
      method,
      params,
      botId: resolveBotIdForSession(runtime, callerSessionId, params),
      targetResourceKey,
      currentOrigin,
      m3GrantToken,
      actionClass,
      callerFencing: { callerToken, requireCallerToken: true }
    })
    return
  }

  const activeLeaseAskId = callerSessionId ? findNonTerminalLeaseAskId(db, callerSessionId) : null
  const sessionHasIssuedToken = hasIssuedCallerTokenForSession(callerSessionId)

  if (sessionHasIssuedToken || activeLeaseAskId) {
    enforceMandateGateway({
      db,
      method,
      params,
      botId: resolveBotIdForSession(runtime, callerSessionId, params),
      targetResourceKey,
      currentOrigin,
      m3GrantToken,
      actionClass,
      callerFencing: {
        callerToken: null,
        askId: activeLeaseAskId,
        requireCallerToken: true
      }
    })
    return
  }

  const botId = resolveBotIdForSession(runtime, callerSessionId, params)
  const isAgentOrBot =
    isAgentRpcCaller(meta?.transportCaller) || meta?.caller !== undefined || botId !== null
  if (!isAgentOrBot || !botId) {
    return
  }
  const hasBundle = new BotCapabilityBundleStore(db).getActiveBundle(botId) !== null
  if (!hasBundle) {
    return
  }
  if (
    isDirectExternalConnectorWrite(method, params) ||
    isWriteRpcMethod(method, params) ||
    Boolean(targetResourceKey) ||
    Boolean(m3GrantToken)
  ) {
    enforceMandateGateway({
      db,
      method,
      params,
      botId,
      targetResourceKey,
      currentOrigin,
      m3GrantToken,
      actionClass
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
