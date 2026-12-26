import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { botGroupMissing } from '../../shared/bots/bot-group-pick'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, type BotsListResult } from './bot'
import {
  formatBotGroupAdd,
  formatBotGroupCreate,
  formatBotGroupList,
  formatBotGroupRemove,
  formatBotGroupShow,
  formatMemberLabel,
  toBotGroupView,
  translateBotGroupRpcError,
  type BotGroupAddResult,
  type BotGroupRemoveResult,
  type BotGroupView
} from './bot-group-format'
import {
  assertUniqueGroupName,
  BOT_GROUP_MAX_LOCAL_MEMBERS,
  parseNewGroupName,
  resolveBotGroup,
  resolveMemberBots
} from './bot-group-selectors'

type GroupsListResponse = RuntimeRpcSuccess<{ groups: BotGroup[] }>

async function listBotGroups(client: HandlerContext['client']): Promise<GroupsListResponse> {
  try {
    return await callBots<{ groups: BotGroup[] }>(client, 'bots.groups.list')
  } catch (error) {
    translateBotGroupRpcError(error)
  }
}

async function listBots(client: HandlerContext['client']): Promise<Bot[]> {
  return (await callBots<BotsListResult>(client, 'bots.list')).result.bots
}

function requireGroupSelector(flags: HandlerContext['flags']): string {
  const selector = getPresentNonBlankStringFlag(flags, 'group')
  if (selector === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing required <group> (or --group <group>).'
    )
  }
  return selector
}

function requireMemberSelectors(flags: HandlerContext['flags'], missingMessage: string): string[] {
  const selectors = getPresentNonBlankRepeatedStringFlag(flags, 'member')
  if (selectors.length === 0) {
    throw new RuntimeClientError('invalid_argument', missingMessage)
  }
  return selectors
}

export const BOT_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'bot group list': async ({ client, json }) => {
    const response = await listBotGroups(client)
    const groups = response.result.groups
    const bots = groups.length > 0 ? await listBots(client) : []
    const views = groups.map((group) => toBotGroupView(group, bots))
    printResult<{ groups: BotGroupView[] }>(
      { ...response, result: { groups: views } },
      json,
      ({ groups: listed }) => formatBotGroupList(listed)
    )
  },

  'bot group show': async ({ flags, client, json }) => {
    const selector = requireGroupSelector(flags)
    const response = await listBotGroups(client)
    const group = resolveBotGroup(response.result.groups, selector)
    const bots = await listBots(client)
    const view = toBotGroupView(group, bots)
    printResult<{ group: BotGroupView }>(
      { ...response, result: { group: view } },
      json,
      ({ group: shown }) => formatBotGroupShow(shown)
    )
  },

  'bot group create': async ({ flags, client, json }) => {
    const name = parseNewGroupName(flags.get('name'))
    const memberSelectors = requireMemberSelectors(
      flags,
      'Pass at least 2 --member <bot> flags to create a bot group.'
    )
    const existingGroups = (await listBotGroups(client)).result.groups
    assertUniqueGroupName(name, existingGroups)
    const bots = await listBots(client)
    const members = resolveMemberBots(bots, existingGroups, memberSelectors, { mode: 'create' })
    if (botGroupMissing(members.length, name, false) === 'pickTwo') {
      throw new RuntimeClientError(
        'invalid_argument',
        'A new bot group requires at least 2 distinct member bots.'
      )
    }
    if (members.length > BOT_GROUP_MAX_LOCAL_MEMBERS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `A bot group can have at most ${BOT_GROUP_MAX_LOCAL_MEMBERS} local member bots.`
      )
    }
    let created: RuntimeRpcSuccess<{ group: BotGroup }>
    try {
      created = await callBots<{ group: BotGroup }>(client, 'bots.groups.create', {
        name,
        botIds: members.map((member) => member.id)
      })
    } catch (error) {
      translateBotGroupRpcError(error, name)
    }
    const view = toBotGroupView(created.result.group, bots)
    printResult<{ group: BotGroupView }>(
      { ...created, result: { group: view } },
      json,
      ({ group }) => formatBotGroupCreate(group)
    )
  },

  'bot group add': async ({ flags, client, json }) => {
    const groupSelector = requireGroupSelector(flags)
    const memberSelectors = requireMemberSelectors(flags, 'Missing required --member')
    const listResponse = await listBotGroups(client)
    const groups = listResponse.result.groups
    const group = resolveBotGroup(groups, groupSelector)
    const bots = await listBots(client)
    const targets = resolveMemberBots(bots, groups, memberSelectors, {
      mode: 'add',
      currentGroup: group
    })
    const currentMemberIds = new Set(group.members.map((member) => member.botId))
    const added = targets.filter((member) => !currentMemberIds.has(member.id))
    const alreadyMembers = targets.filter((member) => currentMemberIds.has(member.id))

    if (added.length === 0) {
      const payload: BotGroupAddResult = {
        group: toBotGroupView(group, bots),
        added: [],
        alreadyMembers,
        changed: false
      }
      printResult({ ...listResponse, result: payload }, json, formatBotGroupAdd)
      return
    }

    const nextBotIds = [
      ...group.members.map((member) => member.botId),
      ...added.map((member) => member.id)
    ]
    if (nextBotIds.length > BOT_GROUP_MAX_LOCAL_MEMBERS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `A bot group can have at most ${BOT_GROUP_MAX_LOCAL_MEMBERS} local member bots.`
      )
    }
    let updated: RuntimeRpcSuccess<{ group: BotGroup }>
    try {
      updated = await callBots<{ group: BotGroup }>(client, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        botIds: nextBotIds
      })
    } catch (error) {
      translateBotGroupRpcError(error, group.name)
    }
    const payload: BotGroupAddResult = {
      group: toBotGroupView(updated.result.group, bots),
      added,
      alreadyMembers,
      changed: true
    }
    printResult({ ...updated, result: payload }, json, formatBotGroupAdd)
  },

  'bot group remove': async ({ flags, client, json }) => {
    const groupSelector = requireGroupSelector(flags)
    const memberSelectors = requireMemberSelectors(flags, 'Missing required --member')
    const listResponse = await listBotGroups(client)
    const groups = listResponse.result.groups
    const group = resolveBotGroup(groups, groupSelector)
    const bots = await listBots(client)
    const targets = resolveMemberBots(bots, groups, memberSelectors, {
      mode: 'remove',
      currentGroup: group
    })
    const currentMemberIds = new Set(group.members.map((member) => member.botId))
    const notMembers = targets.filter((member) => !currentMemberIds.has(member.id))
    if (notMembers.length > 0) {
      const list = notMembers
        .map((member) => `"${formatMemberLabel(member)}" (id: ${member.id})`)
        .join(', ')
      const verb = notMembers.length === 1 ? 'is' : 'are'
      throw new RuntimeClientError(
        'invalid_argument',
        `Bot ${list} ${verb} not a member of bot group "${group.name}".`
      )
    }
    const removeIds = new Set(targets.map((member) => member.id))
    const remainingBotIds = group.members
      .map((member) => member.botId)
      .filter((botId) => !removeIds.has(botId))
    if (botGroupMissing(remainingBotIds.length, group.name, true) === 'pickOne') {
      throw new RuntimeClientError(
        'invalid_argument',
        `Cannot remove all local members from bot group "${group.name}". A bot group must keep at least 1 local member bot.`
      )
    }
    let updated: RuntimeRpcSuccess<{ group: BotGroup }>
    try {
      updated = await callBots<{ group: BotGroup }>(client, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        botIds: remainingBotIds
      })
    } catch (error) {
      translateBotGroupRpcError(error, group.name)
    }
    const payload: BotGroupRemoveResult = {
      group: toBotGroupView(updated.result.group, bots),
      removed: targets,
      changed: true
    }
    printResult({ ...updated, result: payload }, json, formatBotGroupRemove)
  }
}
