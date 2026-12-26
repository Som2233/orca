import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { BOT_GROUP_NAME_MAX_LENGTH } from '../../shared/bots/bot-group-pick'
import { BotNameSchema } from '../../shared/bots/bot-record-schemas'
import { RuntimeClientError } from '../runtime/connection/types'

export const BOT_GROUP_MAX_LOCAL_MEMBERS = 32

export type BotGroupMemberSummary = {
  id: string
  name: string | null
  agent: string | null
  paused: boolean | null
}

type ResolveMembersOptions = {
  mode: 'create' | 'add' | 'remove'
  currentGroup?: BotGroup
}

type MemberResolutionIssue = {
  code: 'invalid_argument' | 'selector_not_found' | 'selector_ambiguous'
  message: string
  candidates?: { id: string; name: string; agent: string }[]
}

const CONTROL_CHARS = /\p{Cc}/u

export function parseNewGroupName(raw: string | boolean | undefined): string {
  if (raw === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--name requires a value; it was passed with none.'
    )
  }
  if (typeof raw !== 'string') {
    throw new RuntimeClientError('invalid_argument', 'Missing required --name')
  }
  if (CONTROL_CHARS.test(raw)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Group names cannot contain control characters.'
    )
  }
  const name = raw.trim()
  if (name.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Group name cannot be empty.')
  }
  if (name.length > BOT_GROUP_NAME_MAX_LENGTH) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Group name cannot exceed ${BOT_GROUP_NAME_MAX_LENGTH} characters.`
    )
  }
  const parsed = BotNameSchema.safeParse(name)
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      parsed.error.issues[0]?.message ?? 'Invalid group name.'
    )
  }
  return parsed.data
}

export function assertUniqueGroupName(name: string, existing: readonly BotGroup[]): void {
  const folded = name.toLowerCase()
  const conflict = existing.find((group) => group.name.toLowerCase() === folded)
  if (conflict) {
    throw new RuntimeClientError(
      'invalid_argument',
      `A bot group named "${conflict.name}" already exists (id: ${conflict.id}).`
    )
  }
}

function formatCandidates(items: readonly { id: string; name: string }[]): string {
  return items.map((item) => `${item.name} (id: ${item.id})`).join(', ')
}

export function resolveBotGroup(groups: readonly BotGroup[], rawSelector: string): BotGroup {
  if (CONTROL_CHARS.test(rawSelector)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Group selector cannot contain control characters.'
    )
  }
  const selector = rawSelector.trim()
  if (selector.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing required <group> (or --group <group>).'
    )
  }
  const byId = groups.filter((group) => group.id === selector)
  if (byId.length === 1) {
    return byId[0]
  }
  const exact = groups.filter((group) => group.name === selector)
  if (exact.length === 1) {
    return exact[0]
  }
  if (exact.length > 1) {
    throw new RuntimeClientError(
      'selector_ambiguous',
      `Multiple bot groups match "${selector}": ${formatCandidates(exact)}. Specify the group id instead.`,
      { selector, candidates: exact.map(({ id, name }) => ({ id, name })) }
    )
  }
  const folded = selector.toLowerCase()
  const ci = groups.filter((group) => group.name.toLowerCase() === folded)
  if (ci.length === 1) {
    return ci[0]
  }
  if (ci.length > 1) {
    throw new RuntimeClientError(
      'selector_ambiguous',
      `Multiple bot groups match "${selector}": ${formatCandidates(ci)}. Specify the group id instead.`,
      { selector, candidates: ci.map(({ id, name }) => ({ id, name })) }
    )
  }
  throw new RuntimeClientError(
    'selector_not_found',
    `Bot group "${selector}" not found. Run 'orca bot group list' to see available groups.`
  )
}

export function resolveMemberBots(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  rawSelectors: readonly string[],
  options: ResolveMembersOptions
): BotGroupMemberSummary[] {
  const resolved: BotGroupMemberSummary[] = []
  const seenIds = new Set<string>()
  const issues: MemberResolutionIssue[] = []

  const pushUnique = (member: BotGroupMemberSummary): void => {
    if (!seenIds.has(member.id)) {
      seenIds.add(member.id)
      resolved.push(member)
    }
  }

  for (const raw of rawSelectors) {
    if (CONTROL_CHARS.test(raw)) {
      issues.push({
        code: 'invalid_argument',
        message: 'Member selector cannot contain control characters.'
      })
      continue
    }
    const selector = raw.trim()
    const match = matchBotSelector(bots, selector)
    if (match.kind === 'ambiguous') {
      issues.push({
        code: 'selector_ambiguous',
        message: `Multiple bots match "${selector}": ${formatCandidates(match.bots)}. Specify the bot id instead.`,
        candidates: match.bots.map(({ id, name, agent }) => ({ id, name, agent }))
      })
      continue
    }
    if (match.kind === 'found') {
      if (options.mode !== 'remove' && match.bot.hostId !== 'local') {
        issues.push({
          code: 'invalid_argument',
          message: `Bot "${match.bot.name}" (id: ${match.bot.id}) is not a local bot on this host and cannot join this group.`
        })
        continue
      }
      pushUnique({
        id: match.bot.id,
        name: match.bot.name,
        agent: match.bot.agent,
        paused: match.bot.paused
      })
      continue
    }
    const nonBotIssue = resolveUnlistedMemberSelector(selector, groups, options, pushUnique)
    if (nonBotIssue) {
      issues.push(nonBotIssue)
    }
  }

  if (issues.length > 0) {
    const code = pickIssueCode(issues)
    const candidates = issues.flatMap((issue) => issue.candidates ?? [])
    throw new RuntimeClientError(
      code,
      issues.map((issue) => issue.message).join('\n'),
      candidates.length > 0 ? { candidates } : undefined
    )
  }
  return resolved
}

function matchBotSelector(
  bots: readonly Bot[],
  selector: string
): { kind: 'found'; bot: Bot } | { kind: 'ambiguous'; bots: Bot[] } | { kind: 'missing' } {
  const byId = bots.find((bot) => bot.id === selector)
  if (byId) {
    return { kind: 'found', bot: byId }
  }
  const exact = bots.filter((bot) => bot.name === selector)
  if (exact.length === 1) {
    return { kind: 'found', bot: exact[0] }
  }
  if (exact.length > 1) {
    return { kind: 'ambiguous', bots: exact }
  }
  const folded = selector.toLowerCase()
  const ci = bots.filter((bot) => bot.name.toLowerCase() === folded)
  if (ci.length === 1) {
    return { kind: 'found', bot: ci[0] }
  }
  if (ci.length > 1) {
    return { kind: 'ambiguous', bots: ci }
  }
  return { kind: 'missing' }
}

function resolveUnlistedMemberSelector(
  selector: string,
  groups: readonly BotGroup[],
  options: ResolveMembersOptions,
  pushUnique: (member: BotGroupMemberSummary) => void
): MemberResolutionIssue | null {
  const folded = selector.toLowerCase()
  const current = options.currentGroup
  if (current && (current.id === selector || current.name.toLowerCase() === folded)) {
    return {
      code: 'invalid_argument',
      message:
        options.mode === 'remove'
          ? `Cannot remove bot group "${current.name}" (id: ${current.id}) from itself; pass a member bot id or name.`
          : `Cannot add bot group "${current.name}" (id: ${current.id}) as a member of itself.`
    }
  }
  if (current && options.mode === 'remove') {
    if (current.members.some((member) => member.botId === selector)) {
      pushUnique({ id: selector, name: null, agent: null, paused: null })
      return null
    }
    const remote = current.remoteMembers?.find(
      (member) => member.botId === selector || member.name.toLowerCase() === folded
    )
    if (remote) {
      return {
        code: 'invalid_argument',
        message: `Bot "${remote.name}" (id: ${remote.botId}) is a remote member on ${remote.computer}; manage remote members from Orca on this host.`
      }
    }
  }
  const otherGroup = groups.find(
    (group) => group.id === selector || group.name.toLowerCase() === folded
  )
  if (otherGroup) {
    return {
      code: 'invalid_argument',
      message: `Cannot use bot group "${otherGroup.name}" (id: ${otherGroup.id}) as a member; pass a bot id or name.`
    }
  }
  return { code: 'selector_not_found', message: `Bot "${selector}" not found.` }
}

function pickIssueCode(
  issues: readonly MemberResolutionIssue[]
): 'invalid_argument' | 'selector_not_found' | 'selector_ambiguous' {
  if (issues.some((issue) => issue.code === 'selector_ambiguous')) {
    return 'selector_ambiguous'
  }
  if (issues.every((issue) => issue.code === 'selector_not_found')) {
    return 'selector_not_found'
  }
  return 'invalid_argument'
}
