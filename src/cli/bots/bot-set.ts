import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'
import {
  buildBotAvatarUploadParams,
  getAvatarFlag,
  mapBotAvatarUploadError,
  readBotAvatarPng
} from './bot-avatar-file'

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

const isUnsupportedSetupEditError = (error: unknown) =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key.*setupEdit/i.test(error.message)

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, cwd, json }) => {
    const setupEdit = parseBotSetSetupEdit(flags)
    const avatarPath = getAvatarFlag(flags)
    if (setupEdit === undefined && avatarPath === undefined) {
      invalid('Pass --agent, --model, --effort, --avatar, or a combination.')
    }
    const botSelector = getRequiredStringFlag(flags, 'bot')
    const avatarPng = avatarPath !== undefined ? await readBotAvatarPng(avatarPath, cwd) : undefined
    const bot = await findBot(client, botSelector)
    let launchResult: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>> | undefined
    if (setupEdit) {
      const botToken = !client.isRemote ? readInjectedBotToken() : undefined
      try {
        launchResult = await callBots<{ bot: Bot }>(client, 'bots.update', {
          botId: bot.id,
          ...(botToken ? { botToken } : {}),
          updates: { setupEdit }
        })
      } catch (error) {
        if (isUnsupportedSetupEditError(error)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'The host running this bot is on an older Orca build that does not support validated bot setup edits yet. Update Orca on that host and try again.'
          )
        }
        throw error
      }
    }
    let avatarResult: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>> | undefined
    if (avatarPng !== undefined) {
      try {
        avatarResult = await callBots<{ bot: Bot }>(
          client,
          'bots.avatar.upload',
          buildBotAvatarUploadParams(launchResult?.result.bot ?? bot, avatarPng)
        )
      } catch (error) {
        throw mapBotAvatarUploadError(error)
      }
    }
    printResult(avatarResult ?? launchResult!, json, ({ bot: updated }) => {
      const lines: string[] = []
      if (launchResult) {
        const model = updated.launch?.model ?? 'the default model'
        const effort = updated.launch?.options?.effort
        lines.push(
          `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
        )
      }
      if (avatarResult) {
        lines.push(`Set ${updated.name}'s picture.`)
      }
      return lines.join('\n')
    })
  }
}
