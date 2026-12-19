import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { readBotFailure } from '../../shared/bots/bot-failure-copy'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import type { BotGroupMemberSummary } from './bot-group-selectors'

export type BotGroupMemberView = BotGroupMemberSummary & {
  sessionId?: string
  remote: boolean
  computer?: string
  environmentId?: string
}

export type BotGroupView = {
  id: string
  name: string
  hostId: string
  revision: number
  memberCount: number
  members: BotGroupMemberView[]
  replyMode: BotGroup['replyMode']
  threadCount: number
  createdAt: number
  latest?: BotGroup['latest']
}

export type BotGroupAddResult = {
  group: BotGroupView
  added: BotGroupMemberSummary[]
  alreadyMembers: BotGroupMemberSummary[]
  changed: boolean
}

export type BotGroupRemoveResult = {
  group: BotGroupView
  removed: BotGroupMemberSummary[]
  changed: boolean
}

export function toBotGroupView(group: BotGroup, bots: readonly Bot[]): BotGroupView {
  const byId = new Map(bots.map((bot) => [bot.id, bot]))
  const localMembers: BotGroupMemberView[] = group.members.map((member) => {
    const bot = byId.get(member.botId)
    return {
      id: member.botId,
      name: bot?.name ?? null,
      agent: bot?.agent ?? null,
      paused: bot?.paused ?? null,
      sessionId: member.sessionId,
      remote: false
    }
  })
  const remoteMembers: BotGroupMemberView[] = (group.remoteMembers ?? []).map((member) => ({
    id: member.botId,
    name: member.name,
    agent: member.agent,
    paused: null,
    remote: true,
    computer: member.computer,
    environmentId: member.environmentId
  }))
  const members = [...localMembers, ...remoteMembers]
  return {
    id: group.id,
    name: group.name,
    hostId: group.hostId,
    revision: group.revision,
    memberCount: members.length,
    members,
    replyMode: group.replyMode,
    threadCount: group.threads?.length ?? 0,
    createdAt: group.createdAt,
    ...(group.latest ? { latest: group.latest } : {})
  }
}

export function formatMemberLabel(member: Pick<BotGroupMemberSummary, 'id' | 'name'>): string {
  return member.name ?? member.id
}

export function formatBotGroupList(groups: readonly BotGroupView[]): string {
  if (groups.length === 0) {
    return 'No bot groups found.'
  }
  return groups
    .map((group) => {
      const noun = group.memberCount === 1 ? 'member' : 'members'
      const summary = group.members.map(formatMemberLabel).join(', ')
      const details = summary ? `${group.memberCount} ${noun}: ${summary}` : `0 ${noun}`
      return `${group.name} (${details})  id: ${group.id}`
    })
    .join('\n')
}

function formatReplyMode(group: BotGroupView): string {
  const { replyMode } = group
  if (replyMode.kind === 'all') {
    return 'all'
  }
  if (replyMode.kind === 'mentions') {
    return 'mentions'
  }
  const replier = group.members.find((member) => member.id === replyMode.botId)
  return `bot (${replier?.name ?? replyMode.botId})`
}

export function formatBotGroupShow(group: BotGroupView): string {
  const lines = [
    `Group: ${group.name}`,
    `ID: ${group.id}`,
    `Revision: ${group.revision}`,
    `Reply mode: ${formatReplyMode(group)}`,
    `Threads: ${group.threadCount}`,
    `Members (${group.memberCount}):`
  ]
  if (group.members.length === 0) {
    lines.push('  (none)')
  } else {
    for (const member of group.members) {
      const attrs: string[] = []
      if (member.agent) {
        attrs.push(member.agent)
      }
      if (member.paused) {
        attrs.push('paused')
      }
      if (member.remote) {
        attrs.push(member.computer ? `remote: ${member.computer}` : 'remote')
      }
      const meta = attrs.length > 0 ? ` (${attrs.join(', ')})` : ''
      const session = member.sessionId ? `  session: ${member.sessionId}` : ''
      lines.push(`  - ${formatMemberLabel(member)}${meta}  id: ${member.id}${session}`)
    }
  }
  return lines.join('\n')
}

export function formatBotGroupCreate(group: BotGroupView): string {
  const noun = group.memberCount === 1 ? 'member' : 'members'
  const names = group.members.map(formatMemberLabel).join(', ')
  return `Created bot group "${group.name}" (id: ${group.id}, ${group.memberCount} ${noun}: ${names}).`
}

export function formatBotGroupAdd(result: BotGroupAddResult): string {
  const { group, added, alreadyMembers } = result
  const alreadyText = alreadyMembers.map(formatMemberLabel).join(', ')
  if (added.length === 0) {
    return `No changes to bot group "${group.name}" (id: ${group.id}); already members: ${alreadyText}.`
  }
  const addedText = added.map(formatMemberLabel).join(', ')
  const noun = group.memberCount === 1 ? 'member' : 'members'
  const suffix = alreadyMembers.length > 0 ? `; already members: ${alreadyText}` : ''
  return `Added ${addedText} to bot group "${group.name}" (id: ${group.id}, ${group.memberCount} ${noun})${suffix}.`
}

export function formatBotGroupRemove(result: BotGroupRemoveResult): string {
  const { group, removed } = result
  const removedText = removed.map(formatMemberLabel).join(', ')
  const noun = group.memberCount === 1 ? 'member' : 'members'
  return `Removed ${removedText} from bot group "${group.name}" (id: ${group.id}, ${group.memberCount} ${noun} remaining).`
}

export function translateBotGroupRpcError(error: unknown, groupName?: string): never {
  if (error instanceof RuntimeClientError) {
    const code = error instanceof RuntimeRpcFailureError ? error.response.error.code : error.code
    const data = error instanceof RuntimeRpcFailureError ? error.response.error.data : error.data
    const botFailure =
      typeof data === 'object' && data !== null && 'botFailure' in data
        ? readBotFailure((data as { botFailure?: unknown }).botFailure)
        : null
    if (
      code === 'method_not_found' ||
      /unknown method|method not found|not implemented/i.test(error.message)
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support bot group CLI commands yet. Update Orca on that host and try again.'
      )
    }
    if (/use the group chat as its human owner/i.test(error.message)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host is running an older build that does not allow CLI bot group mutations yet. Update Orca on that host and try again.'
      )
    }
    if (botFailure?.code === 'groupChanged' || /the group changed/i.test(error.message)) {
      const label = groupName ? `"${groupName}"` : 'target'
      throw new RuntimeClientError(
        'conflict',
        `Bot group ${label} changed concurrently. Re-run the command to apply your changes against the latest group state.`
      )
    }
  }
  throw error
}
