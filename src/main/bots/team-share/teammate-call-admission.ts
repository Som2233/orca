// A workspace teammate's call, once its method is admitted by teammate-method-classes.json. A trusted
// teammate has the owner's access: a call runs as the owner's would, whatever it names, and only what
// a `filtered` list answers is kept to the agent's workspaces (scoped is what the host
// lists, not what it refuses). The shared agent itself, its views and the caller's own connection
// keep the share guard every teammate has, so the tier only ever adds to what a teammate may do.
import type { RpcContext, RpcMethod, RpcStreamingMethod } from '../../runtime/rpc/core'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import {
  TEAMMATE_ACCOUNT_WIDE,
  TEAMMATE_SHARED_AGENT_ONLY,
  teammateMethodClass,
  writesHostTabList,
  writesNamedTabList
} from './teammate-rules'
import type { BotShareMethodAccess } from '../../../shared/bots/bot-share-rpc-methods'
import { botLinearWorkspaces, botSlackApps } from '../../../shared/bot-types'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  agentHasWorkspace,
  type AgentWorkspaceSet
} from '../../runtime/workspaces/process-listing/agent-workspace-set'
import { botOfSession } from '../bot-session-tabs'
import { webhookAgentOf } from '../../runtime/rpc/methods/bots-composio-ingress'
import {
  admitBotShareCall,
  type BotShareRefusal
} from '../../runtime/rpc/dispatch/bot-share-call-admission'
import { NO_WORKSPACES, readTeammateWorkspaceSet } from './agent-workspace-tracker'
import { botShareReachesSession } from './bot-share-chats'
import { chatWorkspaceOf } from './teammate-client-events'
import { withTeammateLists } from './teammate-workspace-lists'
import { withWireWorkspaces } from './teammate-wire-workspaces'
import { withTeammateForwards } from './teammate-emulator-forwards'

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

type Admitted = { method: RpcMethod | RpcStreamingMethod; params: unknown }

const NamedWorkspace = lazyZodSchema(() =>
  z.looseObject({
    worktree: z.string().optional().catch(undefined),
    target: z
      .looseObject({ worktree: z.string().optional().catch(undefined) })
      .optional()
      .catch(undefined)
  })
)

/** The workspace a call names: `worktree`, or a launch `target`'s. A target that makes a new
 *  workspace names it too (`new`); `none` leaves the host's window to pick one. */
function namedWorktree(params: unknown): { worktree: string } | 'new' | 'none' {
  const named = NamedWorkspace.safeParse(params).data
  const worktree = named?.worktree ?? named?.target?.worktree
  return worktree !== undefined ? { worktree } : named?.target ? 'new' : 'none'
}

const NamedAgent = lazyZodSchema(() =>
  z.looseObject({
    botId: z.string().nullable().optional().catch(undefined),
    hookId: z.string().optional().catch(undefined),
    botToken: z.unknown().optional(),
    callerSessionId: z.string().optional().catch(undefined),
    workspaceId: z.string().optional().catch(undefined),
    teamId: z.string().optional().catch(undefined)
  })
)

/** Rule 1: an agent call names nothing but the shared agent; an agent's token is the agent's own,
 *  never a teammate's to send. */
function namesAnotherAgent(
  context: RpcContext,
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): boolean {
  if (!TEAMMATE_SHARED_AGENT_ONLY.has(methodName)) {
    return false
  }
  const named = NamedAgent.safeParse(params).data ?? {}
  if (named.botToken !== undefined || (named.botId !== undefined && named.botId !== scope.botId)) {
    return true
  }
  if (
    named.callerSessionId !== undefined &&
    botOfSession(context.runtime.bots, named.callerSessionId)?.id !== scope.botId
  ) {
    return true
  }
  if (methodName === 'bots.linear.members') {
    const bot = context.runtime.bots.list().find((entry) => entry.id === scope.botId)
    if (
      !bot ||
      !named.workspaceId ||
      !botLinearWorkspaces(bot).some((ws) => ws.workspaceId === named.workspaceId)
    ) {
      return true
    }
  }
  // No team names the agent's first Slack workspace, as the cloud reads it.
  if (methodName === 'bots.slack.members' && named.teamId !== undefined) {
    const bot = context.runtime.bots.list().find((entry) => entry.id === scope.botId)
    if (!bot || !botSlackApps(bot).some((app) => app.teamId === named.teamId)) {
      return true
    }
  }
  return named.hookId !== undefined && webhookAgentOf(context.runtime, named.hookId) !== scope.botId
}

/** Rule 4: in their own Home a teammate's tab writes land in their own workspace; the host's list
 *  methods still refuse it there. Rule 3: a teammate never opens a tab in whatever workspace the host's
 *  window shows, so a tab-list write naming none is refused. */
async function writesHostTabsInOwnHome(
  context: RpcContext,
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): Promise<boolean> {
  if (!writesNamedTabList(methodName)) {
    return false
  }
  const named = namedWorktree(params)
  return (
    named === 'none' ||
    // A view of the owner's own workspace writes the host's list there, as a worker workspace's.
    (writesHostTabList(methodName) &&
      named !== 'new' &&
      !scope.viewsOwnerList &&
      (await context.runtime.callerTabLists.namesOwnHome(named.worktree, scope)))
  )
}

/** Rule 1, for every teammate, before their tier's own rules: an account-wide agent method is refused,
 *  and a shared-agent-only one that names another agent. */
export function teammateAgentRefusal(
  context: RpcContext,
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): BotShareRefusal | null {
  return TEAMMATE_ACCOUNT_WIDE.has(methodName) ||
    namesAnotherAgent(context, scope, methodName, params)
    ? 'method_not_found'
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

/** A workspace teammate reaches chats of the shared agent or its worker workspaces, never another bot's
 *  chats or workspaces outside the shared agent's `agentWorkspaceSet`. */
async function teammateReachesSession(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  sessionId: string,
  cachedWorkspaceSet: { value: AgentWorkspaceSet | null }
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
  cachedWorkspaceSet.value ??= await readWorkspaceSetSafe(runtime, scope)
  return agentHasWorkspace(cachedWorkspaceSet.value, sessionWorkspace)
}

async function refuseTeammateSessionOrAttachmentCall(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  share: Extract<BotShareMethodAccess, { kind: 'chat' | 'attachment' }>,
  params: unknown
): Promise<BotShareRefusal | null> {
  const cachedWorkspaceSet: { value: AgentWorkspaceSet | null } = { value: null }
  if (share.kind === 'chat') {
    const rawSessionId = share.sessionId(params)
    const sessionId = rawSessionId?.trim()
    if (!sessionId) {
      return 'session_not_found'
    }
    await ensureChatHostOpen(runtime)
    return (await teammateReachesSession(runtime, scope, sessionId, cachedWorkspaceSet))
      ? null
      : 'session_not_found'
  }
  const path = share.path(params)
  await ensureChatHostOpen(runtime)
  const claimed = path
    ? ((await getAgentSessionAttachmentStore()?.claimingSessions(path)) ?? [])
    : []
  for (const sessionId of claimed) {
    if (await teammateReachesSession(runtime, scope, sessionId, cachedWorkspaceSet)) {
      return null
    }
  }
  return 'session_not_found'
}

export async function admitTeammateCall<A extends Admitted>(
  context: RpcContext,
  scope: BotShareCallerScope,
  admitted: A
): Promise<A | { refusal: BotShareRefusal }> {
  const { method, params } = admitted
  // The shared agent itself, its views, and the caller's own connection: as for any teammate.
  if (method.share !== 'not-shared' && ['bot', 'scoped', 'self'].includes(method.share.kind)) {
    const answer = await admitBotShareCall(context.runtime, scope, method.share, params)
    return 'refusal' in answer
      ? answer
      : { ...admitted, method: withWireWorkspaces(method), params: answer.params }
  }
  if (
    method.share !== 'not-shared' &&
    (method.share.kind === 'chat' || method.share.kind === 'attachment')
  ) {
    const refusal = await refuseTeammateSessionOrAttachmentCall(
      context.runtime,
      scope,
      method.share,
      params
    )
    if (refusal) {
      return { refusal }
    }
  }
  const kind = teammateMethodClass(method.name)
  if (kind === 'refused' || (await writesHostTabsInOwnHome(context, scope, method.name, params))) {
    return { refusal: 'method_not_found' }
  }
  const listed = kind === 'filtered' ? withTeammateLists(method) : withTeammateForwards(method)
  return { ...admitted, method: withWireWorkspaces(listed) }
}
