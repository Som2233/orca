// Syntactic request-target extraction for the RPC mandate gateway (SRC-14).
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  folderWorkspaceKey,
  isWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../shared/workspace/identity/workspace-scope'
import type { botOfSession } from '../../../bots/bot-session-tabs'
import { isNativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import type { OrchestrationEntryCaller } from '../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcRequest } from '../core'
import { ORCA_SESSION_CALLER_TOKEN_ENV } from './caller-session-token-registry'

const PATH_SELECTOR_PREFIX = 'path:'
const ID_SELECTOR_PREFIX = 'id:'

const WILDCARD_SESSION_IDS_WRITE_METHODS: ReadonlySet<string> = new Set([
  'agentSession.restartContinue',
  'agentSession.restartResumableDismiss',
  'agentSession.restartResume'
])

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
  targetSessionIds: readonly string[]
  scratchFolderNames: readonly string[]
  targetWorkspaceId: string | null
  isWildcardSessionWrite: boolean
  compatAgentSessionId: string | null
  paramBotId: string | null
  scopeBotId: string | null
  m3GrantToken: string | null
  targetResourceKey: string | null
  currentOrigin: string | null
  actionClass: string | null
}

export function readNonEmptyString(value: unknown): string | null {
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

function readParamStringArray(params: unknown, key: string): string[] {
  if (typeof params !== 'object' || params === null || !(key in params)) {
    return []
  }
  const raw = Reflect.get(params, key)
  if (!Array.isArray(raw)) {
    return []
  }
  const result: string[] = []
  for (const item of raw) {
    const str = readNonEmptyString(item)
    if (str) {
      result.push(str)
    }
  }
  return result
}

function extractScratchFolderNames(raw: string | null, requirePathPrefix: boolean): string[] {
  if (!raw) {
    return []
  }
  const hasPathPrefix = raw.startsWith(PATH_SELECTOR_PREFIX)
  if (requirePathPrefix && !hasPathPrefix) {
    return []
  }
  const pathBody = hasPathPrefix ? raw.slice(PATH_SELECTOR_PREFIX.length) : raw
  const matches: string[] = []
  for (const segment of pathBody.split(/[/\\]+/)) {
    const lower = segment.toLowerCase()
    if (isNativeChatScratchFolderName(lower)) {
      matches.push(lower)
    }
  }
  return matches
}

export function normalizeWorkspaceTarget(raw: string | null): string | null {
  if (!raw) {
    return null
  }
  const stripped = raw.startsWith(ID_SELECTOR_PREFIX)
    ? raw.slice(ID_SELECTOR_PREFIX.length).trim()
    : raw
  if (!stripped || stripped.startsWith(PATH_SELECTOR_PREFIX)) {
    return null
  }
  return physicalWorkspaceOf(stripped)
}

export function sameWorkspaceTarget(left: string | null | undefined, right: string): boolean {
  const normalizedLeft = normalizeWorkspaceTarget(readNonEmptyString(left))
  if (!normalizedLeft) {
    return false
  }
  return (
    normalizedLeft === right ||
    workspaceKeyOfRow(normalizedLeft) === workspaceKeyOfRow(right) ||
    (!isWorkspaceKey(right) && normalizedLeft === folderWorkspaceKey(right)) ||
    (!isWorkspaceKey(normalizedLeft) && folderWorkspaceKey(normalizedLeft) === right)
  )
}

function resolveScopeBotId(callerScope: RpcCallerScope | undefined): string | null {
  return callerScope?.kind === 'bot-share' ? readNonEmptyString(callerScope.botId) : null
}

export function resolveMandateRequestTarget(
  method: string,
  params: unknown,
  meta?: RpcDispatcherMandateMeta
): ResolvedMandateRequestTarget {
  const envelopeToken = readNonEmptyString(meta?.request?.sessionCallerToken)
  const callerToken = envelopeToken ?? readParamString(params, ORCA_SESSION_CALLER_TOKEN_ENV)
  const sessionFromCaller = sessionCallerOf(meta?.caller)
  const compatAgentSessionId = readNonEmptyString(
    meta?.request?.orchestrationCompatibilityEvidence?.agentSessionId
  )
  const paramSessionIds = readParamStringArray(params, 'sessionIds')
  const sessionIdSet = new Set<string>()
  for (const candidate of [
    sessionFromCaller?.orcaSessionId,
    sessionFromCaller?.sessionId,
    compatAgentSessionId,
    readParamString(params, 'sessionId'),
    readNestedParamString(params, 'envelope', 'sessionId'),
    readNestedParamString(params, 'target', 'sessionId'),
    readNestedParamString(params, 'forkFrom', 'sessionId'),
    ...paramSessionIds
  ]) {
    const clean = readNonEmptyString(candidate)
    if (clean) {
      sessionIdSet.add(clean)
    }
  }
  const targetSessionIds = [...sessionIdSet]
  const scratchSet = new Set<string>([
    ...extractScratchFolderNames(readParamString(params, 'scratchFolder'), false),
    ...extractScratchFolderNames(readParamString(params, 'worktree'), true)
  ])
  const targetWorkspaceId = normalizeWorkspaceTarget(
    readParamString(params, 'workspaceId') ??
      readNestedParamString(params, 'location', 'workspaceId') ??
      (method === 'agentSession.create' ? readParamString(params, 'worktree') : null)
  )
  const targetResourceKey =
    readParamString(params, 'resourceKey') ??
    readParamString(params, 'surfaceLockKey') ??
    readParamString(params, 'profile')

  return {
    callerToken,
    callerSessionId: targetSessionIds[0] ?? null,
    targetSessionIds,
    scratchFolderNames: [...scratchSet],
    targetWorkspaceId,
    isWildcardSessionWrite:
      WILDCARD_SESSION_IDS_WRITE_METHODS.has(method) && paramSessionIds.length === 0,
    compatAgentSessionId,
    paramBotId: readParamString(params, 'botId'),
    scopeBotId: resolveScopeBotId(meta?.callerScope),
    m3GrantToken: readParamString(params, 'm3GrantToken'),
    targetResourceKey,
    currentOrigin: readParamString(params, 'url'),
    actionClass: readParamString(params, 'actionClass')
  }
}
