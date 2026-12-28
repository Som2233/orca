// Session and workspace boundary admission checks for workspace-tier teammate RPC calls.
import type { BotShareMethodAccess } from '../../../shared/bots/bot-share-rpc-methods'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import { isPersonWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import {
  folderWorkspaceKey,
  isWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import type { BotShareRefusal } from '../../runtime/rpc/dispatch/bot-share-call-admission'
import {
  agentHasWorkspace,
  type AgentWorkspaceSet
} from '../../runtime/workspaces/process-listing/agent-workspace-set'
import { botOfSession } from '../bot-session-tabs'
import { NO_WORKSPACES, readTeammateWorkspaceSet } from './agent-workspace-tracker'
import { botShareReachesSession } from './bot-share-chats'
import { chatWorkspaceOf } from './teammate-client-events'

const PARAMETERLESS_AGENT_SESSION_METHODS: ReadonlySet<string> = new Set([
  'agentSession.agents',
  'agentSession.subscribeAvailability'
])
const CREATE_OR_ENSURE_SESSION_METHODS: ReadonlySet<string> = new Set([
  'agentSession.create',
  'agentSession.ensure'
])
const WORKSPACE_ONLY_AGENT_SESSION_METHODS: ReadonlySet<string> = new Set([
  'agentSession.sleepWorkspace',
  'agentSession.createSupport'
])

type WorkspaceCache = { value: AgentWorkspaceSet | null }

function fieldOf(value: unknown, ...path: string[]): unknown {
  let current: unknown = value
  for (const key of path) {
    if (typeof current !== 'object' || current === null || !(key in current)) {
      return undefined
    }
    current = Reflect.get(current, key)
  }
  return current
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function unwrapWorkspaceSelector(raw: string): string | null {
  const trimmed = raw.trim()
  const stripped = trimmed.startsWith('id:') ? trimmed.slice('id:'.length).trim() : trimmed
  return stripped && !stripped.startsWith('path:') && !isPersonWorkspaceKey(stripped)
    ? stripped
    : null
}

async function ensureChatHostOpen(runtime: RpcContext['runtime']): Promise<void> {
  if (typeof runtime.ensureStructuredAgentSessionHost === 'function') {
    await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  }
}

async function readWorkspaceSetSafe(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope
): Promise<AgentWorkspaceSet> {
  return typeof runtime.readAgentWorkspaceSet === 'function'
    ? await readTeammateWorkspaceSet(runtime, scope)
    : NO_WORKSPACES
}

/** A workspace teammate reaches workspaces in the shared agent's `agentWorkspaceSet`, never another bot's Home. */
async function teammateReachesWorkspace(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  rawWorkspace: string,
  cache: WorkspaceCache
): Promise<boolean> {
  const workspace = unwrapWorkspaceSelector(rawWorkspace)
  if (!workspace) {
    return false
  }
  const bots = runtime.bots.list()
  const homeBot =
    botOfHomeWorkspace(bots, workspace) ??
    (!isWorkspaceKey(workspace) ? botOfHomeWorkspace(bots, folderWorkspaceKey(workspace)) : null)
  if (homeBot !== null && homeBot.id !== scope.botId) {
    return false
  }
  cache.value ??= await readWorkspaceSetSafe(runtime, scope)
  return agentHasWorkspace(cache.value, workspace)
}

/** A workspace teammate reaches chats of the shared agent or its worker workspaces, never another bot's
 *  chats or workspaces outside the shared agent's `agentWorkspaceSet`. */
async function teammateReachesSession(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  sessionId: string,
  cache: WorkspaceCache
): Promise<boolean> {
  const ownerBot = botOfSession(runtime.bots, sessionId)
  if (ownerBot !== null && ownerBot.id !== scope.botId) {
    return false
  }
  if (botShareReachesSession(runtime, scope, sessionId)) {
    return true
  }
  const sessionWorkspace = chatWorkspaceOf(sessionId)
  if (!sessionWorkspace) {
    return false
  }
  cache.value ??= await readWorkspaceSetSafe(runtime, scope)
  return agentHasWorkspace(cache.value, sessionWorkspace)
}

function collectSessionIdsFromParams(params: unknown): {
  sessionIds: string[]
  malformedArray: boolean
} {
  const seen = new Set<string>()
  for (const candidate of [
    nonEmptyString(fieldOf(params, 'sessionId')),
    nonEmptyString(fieldOf(params, 'envelope', 'sessionId')),
    nonEmptyString(fieldOf(params, 'target', 'sessionId'))
  ]) {
    if (candidate) {
      seen.add(candidate)
    }
  }
  const rawList = fieldOf(params, 'sessionIds')
  if (rawList !== undefined) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return { sessionIds: [], malformedArray: true }
    }
    for (const item of rawList) {
      const id = nonEmptyString(item)
      if (!id) {
        return { sessionIds: [], malformedArray: true }
      }
      seen.add(id)
    }
  }
  return { sessionIds: [...seen], malformedArray: false }
}

/** Enforces session, workspace (`modelCatalog`), and attachment isolation for shared `chat`/`attachment` methods. */
export async function refuseTeammateSessionOrAttachmentCall(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  methodName: string,
  share: Extract<BotShareMethodAccess, { kind: 'chat' | 'attachment' }>,
  params: unknown
): Promise<BotShareRefusal | null> {
  const cache: WorkspaceCache = { value: null }
  if (share.kind === 'chat') {
    if (methodName === 'agentSession.modelCatalog') {
      const rawSessionId = fieldOf(params, 'sessionId')
      if (rawSessionId !== undefined) {
        const sessionId = share.sessionId(params)?.trim()
        if (!sessionId) {
          return 'session_not_found'
        }
        await ensureChatHostOpen(runtime)
        if (!(await teammateReachesSession(runtime, scope, sessionId, cache))) {
          return 'session_not_found'
        }
      }
      const rawWorktree = fieldOf(params, 'worktree')
      if (rawWorktree !== undefined) {
        const worktree = nonEmptyString(rawWorktree)
        if (!worktree || !(await teammateReachesWorkspace(runtime, scope, worktree, cache))) {
          return 'session_not_found'
        }
      }
      return null
    }
    const sessionId = share.sessionId(params)?.trim()
    if (!sessionId) {
      return 'session_not_found'
    }
    await ensureChatHostOpen(runtime)
    return (await teammateReachesSession(runtime, scope, sessionId, cache))
      ? null
      : 'session_not_found'
  }
  const path = share.path(params)
  await ensureChatHostOpen(runtime)
  const claimed = path
    ? ((await getAgentSessionAttachmentStore()?.claimingSessions(path)) ?? [])
    : []
  for (const sessionId of claimed) {
    if (await teammateReachesSession(runtime, scope, sessionId, cache)) {
      return null
    }
  }
  return 'session_not_found'
}

/** Enforces session and workspace isolation for `not-shared` `scoped` `agentSession.*` / `antigravitySwarm.*` methods. */
export async function refuseTeammateUnsharedSessionCall(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): Promise<BotShareRefusal | null> {
  if (
    (!methodName.startsWith('agentSession.') && !methodName.startsWith('antigravitySwarm.')) ||
    PARAMETERLESS_AGENT_SESSION_METHODS.has(methodName)
  ) {
    return null
  }
  const cache: WorkspaceCache = { value: null }

  if (CREATE_OR_ENSURE_SESSION_METHODS.has(methodName)) {
    const sessionId =
      nonEmptyString(fieldOf(params, 'envelope', 'sessionId')) ??
      nonEmptyString(fieldOf(params, 'sessionId'))
    if (!sessionId) {
      return 'session_not_found'
    }
    await ensureChatHostOpen(runtime)
    const forkSessionId = nonEmptyString(fieldOf(params, 'forkFrom', 'sessionId'))
    if (forkSessionId && !(await teammateReachesSession(runtime, scope, forkSessionId, cache))) {
      return 'session_not_found'
    }
    const resumeWs = nonEmptyString(fieldOf(params, 'resumeFrom', 'cliSource', 'workspaceId'))
    if (resumeWs && !(await teammateReachesWorkspace(runtime, scope, resumeWs, cache))) {
      return 'session_not_found'
    }
    const targetWorkspace =
      nonEmptyString(fieldOf(params, 'worktree')) ??
      nonEmptyString(fieldOf(params, 'location', 'workspaceId'))
    const exists =
      chatWorkspaceOf(sessionId) !== undefined || botOfSession(runtime.bots, sessionId) !== null
    if (exists && !(await teammateReachesSession(runtime, scope, sessionId, cache))) {
      return 'session_not_found'
    }
    if (
      (!exists && !targetWorkspace) ||
      (targetWorkspace !== null &&
        !(await teammateReachesWorkspace(runtime, scope, targetWorkspace, cache)))
    ) {
      return 'session_not_found'
    }
    return null
  }

  if (WORKSPACE_ONLY_AGENT_SESSION_METHODS.has(methodName)) {
    const ws =
      nonEmptyString(fieldOf(params, 'workspaceId')) ?? nonEmptyString(fieldOf(params, 'worktree'))
    return ws && (await teammateReachesWorkspace(runtime, scope, ws, cache))
      ? null
      : 'session_not_found'
  }

  const { sessionIds, malformedArray } = collectSessionIdsFromParams(params)
  if (malformedArray || sessionIds.length === 0) {
    return 'session_not_found'
  }
  await ensureChatHostOpen(runtime)
  for (const sessionId of sessionIds) {
    if (!(await teammateReachesSession(runtime, scope, sessionId, cache))) {
      return 'session_not_found'
    }
  }
  const extraWorkspace = nonEmptyString(fieldOf(params, 'workspaceId'))
  return extraWorkspace !== null &&
    !(await teammateReachesWorkspace(runtime, scope, extraWorkspace, cache))
    ? 'session_not_found'
    : null
}
