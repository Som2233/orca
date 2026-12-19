import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BotSetupEditSchema,
  type BotSetupEdit,
  type BotUpdateParams
} from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'
import {
  assertBotNameAvailableInList,
  buildBotSetNoopEnvelope,
  buildBotSetResultEnvelope,
  formatBotSetOutput,
  mapBotSetUpdateError,
  parseBotSetNameFlag,
  resolveBotForSet
} from './bot-set-name'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit | undefined {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    return undefined
  }
  if (rawAgent === 'bot') {
    invalid(`--agent bot is only for bot automations; pass one of: ${BOT_AGENTS.join(', ')}.`)
  }
  if (rawAgent !== undefined && !isBotAgent(rawAgent)) {
    const heldBack = BOT_HELD_BACK_AGENTS.some((entry) => entry === rawAgent)
    invalid(
      `Bots can't run on ${rawAgent}${heldBack ? ' yet' : ''}; use one of: ${BOT_AGENTS.join(', ')}.`
    )
  }
  const parsed = BotSetupEditSchema.safeParse({
    ...(rawAgent !== undefined ? { agent: rawAgent } : {}),
    ...(rawModel !== undefined ? { model: defaultToNull(rawModel) } : {}),
    ...(rawEffort !== undefined ? { effort: defaultToNull(rawEffort) } : {})
  })
  if (!parsed.success) {
    invalid(parsed.error.issues[0]?.message ?? 'Invalid launch choice')
  }
  return parsed.data
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const name = parseBotSetNameFlag(flags)
    const setupEdit = parseBotSetSetupEdit(flags)
    if (name === undefined && setupEdit === undefined) {
      invalid('Nothing to update. Pass at least one of --name, --agent, --model, or --effort.')
    }
    const selector = getRequiredStringFlag(flags, 'bot')
    const { listResponse, bot, bots } = await resolveBotForSet(client, selector)
    const renameRequested = name !== undefined && name !== bot.name
    if (renameRequested) {
      assertBotNameAvailableInList(bots, name, bot.id)
    }
    if (!renameRequested && setupEdit === undefined) {
      printResult(buildBotSetNoopEnvelope(listResponse, bot), json, (value) =>
        formatBotSetOutput(value, { hasNameFlag: true, hasSetupFlags: false })
      )
      return
    }
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const updates: BotUpdateParams['updates'] = {
      ...(renameRequested ? { name } : {}),
      ...(setupEdit ? { setupEdit } : {})
    }
    let result: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>>
    try {
      result = await callBots<{ bot: Bot }>(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates
      })
    } catch (error) {
      throw mapBotSetUpdateError(error, { selector, name })
    }
    printResult(buildBotSetResultEnvelope(result, bot, result.result.bot), json, (value) =>
      formatBotSetOutput(value, {
        hasNameFlag: name !== undefined,
        hasSetupFlags: setupEdit !== undefined
      })
    )
  }
}
