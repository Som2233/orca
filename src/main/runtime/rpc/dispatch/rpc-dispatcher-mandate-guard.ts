// RpcDispatcher & connector entrypoints into Scheme B mandate gateway (SRC-14).
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import {
  hasAnyIssuedCallerToken,
  hasIssuedCallerTokenForSession
} from './caller-session-token-registry'
import { enforceMandateGateway } from './mandate-gateway-guard'
import {
  isBotShareHumanUiChatReadMethod,
  isDirectExternalConnectorWrite,
  isWriteRpcMethod,
  resolveMandateGatewayMode
} from './mandate-rpc-policy'
import {
  readParamString,
  resolveMandateRequestTarget,
  type GuardableRuntime,
  type ResolvedMandateRequestTarget,
  type RpcDispatcherMandateMeta
} from './rpc-mandate-request-target'
import {
  enrichMandateRequestTarget,
  findAnyNonTerminalLeaseAskId,
  findFirstNonTerminalLeaseAskId,
  findNonTerminalLeaseAskId,
  hasCrossBotTargetForBotShare,
  hasSqliteDb,
  resolveCandidateBotIds,
  resolveGuardOrchestrationDb,
  selectStrictestBundledBotId
} from './rpc-mandate-target-enrichment'

export type { RpcDispatcherMandateMeta } from './rpc-mandate-request-target'

function hasUnattachedHumanUiTransport(
  target: Pick<
    ResolvedMandateRequestTarget,
    'callerToken' | 'compatAgentSessionId' | 'm3GrantToken'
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
  return isPersonRpcCaller({ caller: meta?.transportCaller, plugin: meta?.plugin })
}

/**
 * Transport-proven host human UI callers (desktop, paired desktop/phone; never CLI, paired CLI
 * agent, plugins, or bot-share) are exempt from bot caller-token fencing and bot mandate caps when
 * no token/compat/M3/orchestration identity is attached.
 */
function isExemptHostHumanUiCaller(
  target: Pick<
    ResolvedMandateRequestTarget,
    'callerToken' | 'compatAgentSessionId' | 'm3GrantToken'
  >,
  meta?: RpcDispatcherMandateMeta
): boolean {
  return meta?.callerScope?.kind !== 'bot-share' && hasUnattachedHumanUiTransport(target, meta)
}

/**
 * Human `bot-share` UI callers are exempt ONLY for strictly read-only shared chat-viewing RPCs
 * (without `targetResourceKey` and never targeting another bot), while write/mutation RPCs and
 * cross-bot targets stay fenced.
 */
function isExemptBotShareHumanUiCaller(
  runtime: GuardableRuntime,
  db: OrchestrationDb | null,
  method: string,
  target: Pick<
    ResolvedMandateRequestTarget,
    | 'callerToken'
    | 'compatAgentSessionId'
    | 'm3GrantToken'
    | 'targetResourceKey'
    | 'paramBotId'
    | 'scopeBotId'
  >,
  targetSessionIds: readonly string[],
  workspaceBotId: string | null,
  meta?: RpcDispatcherMandateMeta
): boolean {
  if (meta?.callerScope?.kind !== 'bot-share' || !hasUnattachedHumanUiTransport(target, meta)) {
    return false
  }
  return (
    !target.targetResourceKey &&
    isBotShareHumanUiChatReadMethod(method) &&
    !hasCrossBotTargetForBotShare(runtime, db, {
      targetSessionIds,
      workspaceBotId,
      paramBotId: target.paramBotId,
      scopeBotId: target.scopeBotId
    })
  )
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
 * - Resolves multi-session targets (`sessionId`, `envelope.sessionId`, `target.sessionId`,
 *   `sessionIds[]`), scratch-folder reverse lookups (`scratchFolder`, `path:` scratch `worktree`),
 *   `workspaceId` bindings, and wildcard restart writes.
 * - Fails closed when any targeted session (or wildcard scope) hits an issued caller token or
 *   non-terminal lease even if the caller omits or strips the caller token.
 * - Enforces direct connector write blocks and M1/M3 rules for harness-bundled bots.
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
  const target = resolveMandateRequestTarget(method, params, meta)
  if (isExemptHostHumanUiCaller(target, meta)) {
    return
  }
  const hasLookupSignal = Boolean(
    target.callerToken ||
    target.targetSessionIds.length > 0 ||
    target.scratchFolderNames.length > 0 ||
    target.targetWorkspaceId ||
    target.isWildcardSessionWrite ||
    target.paramBotId ||
    target.scopeBotId
  )
  if (!hasLookupSignal) {
    return
  }

  const directHasIssuedToken = target.targetSessionIds.some((sid) =>
    hasIssuedCallerTokenForSession(sid)
  )
  const anyIssuedToken = hasAnyIssuedCallerToken()
  const requireDb =
    Boolean(target.callerToken) ||
    directHasIssuedToken ||
    (anyIssuedToken &&
      (target.scratchFolderNames.length > 0 ||
        target.targetWorkspaceId !== null ||
        target.isWildcardSessionWrite))
  const db = resolveGuardOrchestrationDb(runtime, requireDb)

  const { targetSessionIds, workspaceBotId } = enrichMandateRequestTarget(runtime, db, target)
  if (
    isExemptBotShareHumanUiCaller(
      runtime,
      db,
      method,
      target,
      targetSessionIds,
      workspaceBotId,
      meta
    )
  ) {
    return
  }
  if (!hasSqliteDb(db)) {
    return
  }

  const candidateBotIds = resolveCandidateBotIds(
    runtime,
    db,
    targetSessionIds,
    workspaceBotId,
    target.paramBotId,
    target.scopeBotId
  )
  const bundledBotId = selectStrictestBundledBotId(db, candidateBotIds)
  const effectiveBotId = bundledBotId ?? candidateBotIds[0] ?? null
  const baseInput = {
    db,
    method,
    params,
    botId: effectiveBotId,
    targetResourceKey: target.targetResourceKey,
    currentOrigin: target.currentOrigin,
    m3GrantToken: target.m3GrantToken,
    actionClass: target.actionClass
  }

  if (target.isWildcardSessionWrite) {
    const anyLeaseAskId = findAnyNonTerminalLeaseAskId(db)
    if (anyIssuedToken || anyLeaseAskId) {
      if (target.callerToken) {
        enforceMandateGateway({
          ...baseInput,
          callerFencing: { callerToken: target.callerToken, requireCallerToken: true }
        })
        if (resolveMandateGatewayMode() === 'enforce') {
          throw new OrchestrationError(
            'mandate_denied',
            `Wildcard session write RPC "${method}" is denied while fenced sessions are active.`
          )
        }
        return
      }
      enforceMandateGateway({
        ...baseInput,
        callerFencing: { callerToken: null, askId: anyLeaseAskId, requireCallerToken: true }
      })
      return
    }
  }

  if (target.callerToken) {
    enforceMandateGateway({
      ...baseInput,
      callerFencing: { callerToken: target.callerToken, requireCallerToken: true }
    })
    return
  }

  const sessionHasIssuedToken = targetSessionIds.some((sid) => hasIssuedCallerTokenForSession(sid))
  const activeLeaseAskId = findFirstNonTerminalLeaseAskId(db, targetSessionIds)
  if (sessionHasIssuedToken || activeLeaseAskId) {
    enforceMandateGateway({
      ...baseInput,
      callerFencing: { callerToken: null, askId: activeLeaseAskId, requireCallerToken: true }
    })
    return
  }

  if (bundledBotId && shouldEnforceBundledBotMandate(method, params, target)) {
    enforceMandateGateway({ ...baseInput, botId: bundledBotId })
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
