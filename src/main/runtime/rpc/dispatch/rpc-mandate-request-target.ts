// Request-target resolution and cross-bot defense-in-depth helpers for the RPC mandate guard.
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcRequest } from '../core'
import {
  getLatestCallerTokenBindingForSession,
  hasIssuedCallerTokenForOtherBot,
  ORCA_SESSION_CALLER_TOKEN_ENV
} from './caller-session-token-registry'

export type GuardableRuntime = {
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

export type ResolvedMandateRequestTarget = {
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

export function readParamString(params: unknown, key: string): string | null {
  if (typeof params !== 'object' || params === null || !(key in params)) {
    return null
  }
  return readNonEmptyString(Reflect.get(params, key))
}

function readNestedParamString(params: unknown, outerKey: string, innerKey: string): string | null {
  if (typeof params !== 'object' || params === null || !(outerKey in params)) {
    return null
  }
  return readParamString(Reflect.get(params, outerKey), innerKey)
}

function resolveScopeBotId(callerScope: RpcCallerScope | undefined): string | null {
  return callerScope?.kind === 'bot-share' ? readNonEmptyString(callerScope.botId) : null
}

export function resolveBotIdForSession(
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

export function resolveMandateRequestTarget(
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
    readParamString(params, 'sessionId') ??
    readNestedParamString(params, 'envelope', 'sessionId')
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

export function hasSqliteDb(db: OrchestrationDb | null | undefined): db is OrchestrationDb {
  return Boolean(db && db.db && typeof db.db.prepare === 'function')
}

export function resolveGuardOrchestrationDb(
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

export function findNonTerminalLeaseAskId(db: OrchestrationDb, sessionId: string): string | null {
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

function hasCrossBotLeaseForSession(
  db: OrchestrationDb,
  sessionId: string,
  allowedBotId: string
): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 AS hit FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ?
         AND state IN ('active', 'nudged', 'paused_auth_challenge', 'escalated')
         AND target_bot != ?
       LIMIT 1`
    )
    .get(sessionId, allowedBotId)
  return Boolean(row)
}

export function hasCrossBotTargetForBotShare(
  runtime: GuardableRuntime,
  target: Pick<ResolvedMandateRequestTarget, 'callerSessionId' | 'paramBotId' | 'scopeBotId'>,
  sessionHasIssuedToken: boolean
): boolean {
  const scopeBotId = target.scopeBotId
  if (!scopeBotId) {
    return true
  }
  if (target.paramBotId !== null && target.paramBotId !== scopeBotId) {
    return true
  }
  if (!target.callerSessionId) {
    return false
  }
  if (runtime.bots && runtime.bots.enabled?.() !== false) {
    const sessionBot = botOfSession(runtime.bots, target.callerSessionId)
    if (sessionBot && sessionBot.id !== scopeBotId) {
      return true
    }
  }
  const latestTokenBinding = getLatestCallerTokenBindingForSession(target.callerSessionId)
  if (
    (latestTokenBinding?.botId && latestTokenBinding.botId !== scopeBotId) ||
    hasIssuedCallerTokenForOtherBot(target.callerSessionId, scopeBotId)
  ) {
    return true
  }
  const db = resolveGuardOrchestrationDb(runtime, sessionHasIssuedToken)
  return hasSqliteDb(db) && hasCrossBotLeaseForSession(db, target.callerSessionId, scopeBotId)
}
