import { BOT_NAME_MAX_LENGTH, BotNameSchema, type Bot } from '../../shared/bot-types'
import { sameBotAgentSetup } from '../../shared/bots/bot-agent-setup'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { callBots, type BotsListResult, type HostBot } from './bot'

const DISALLOWED_BOT_NAME_CHARS = /[\p{Cc}\u2028\u2029]/u

export type BotSetCommandResult = {
  bot: Bot
  botId: string
  previousName: string
  name: string
  changed: boolean
}

export function validateBotNameInput(raw: string): string {
  if (raw.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Bot name cannot be empty.')
  }
  if (DISALLOWED_BOT_NAME_CHARS.test(raw)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Bot name cannot contain newlines or control characters.'
    )
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Bot name cannot be empty.')
  }
  if (trimmed.length > BOT_NAME_MAX_LENGTH) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Bot name cannot exceed ${BOT_NAME_MAX_LENGTH} characters.`
    )
  }
  const parsed = BotNameSchema.safeParse(trimmed)
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      parsed.error.issues[0]?.message ?? 'Invalid bot name.'
    )
  }
  return parsed.data
}

export function parseBotSetNameFlag(flags: Map<string, string | boolean>): string | undefined {
  const raw = getOptionalStringFlagAllowingEmpty(flags, 'name')
  return raw === undefined ? undefined : validateBotNameInput(raw)
}

export async function resolveBotForSet(
  client: HandlerContext['client'],
  selector: string
): Promise<{
  listResponse: RuntimeRpcSuccess<BotsListResult>
  bot: HostBot
  bots: readonly HostBot[]
}> {
  const trimmed = selector.trim()
  if (trimmed.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --bot')
  }
  const listResponse = await callBots<BotsListResult>(client, 'bots.list')
  const { bots } = listResponse.result
  const byId = bots.find((entry) => entry.id === trimmed)
  if (byId) {
    return { listResponse, bot: byId, bots }
  }
  const exact = bots.filter((entry) => entry.name === trimmed)
  if (exact.length === 1) {
    return { listResponse, bot: exact[0], bots }
  }
  const key = trimmed.toLowerCase()
  const matched = bots.filter((entry) => entry.name.toLowerCase() === key)
  if (matched.length === 1) {
    return { listResponse, bot: matched[0], bots }
  }
  if (matched.length > 1) {
    const ids = matched.map((entry) => `${entry.name} (${entry.id})`).join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `Multiple bots match "${trimmed}": ${ids}. Pass the bot ID with --bot.`
    )
  }
  throw new RuntimeClientError(
    'bot_not_found',
    `Bot "${trimmed}" not found. Run 'orca bot list' to see available bots.`
  )
}

export function assertBotNameAvailableInList(
  bots: readonly Pick<Bot, 'id' | 'name'>[],
  name: string,
  botId: string
): void {
  const key = name.trim().toLowerCase()
  if (bots.some((entry) => entry.id !== botId && entry.name.toLowerCase() === key)) {
    throw new RuntimeClientError('bot_name_taken', `A bot named "${name}" already exists.`)
  }
}

function rewriteClientError(
  error: RuntimeClientError,
  code: string,
  message: string
): RuntimeClientError {
  if (error instanceof RuntimeRpcFailureError) {
    return new RuntimeRpcFailureError({
      ...error.response,
      error: { ...error.response.error, code, message }
    })
  }
  return new RuntimeClientError(code, message, error.data)
}

export function mapBotSetUpdateError(
  error: unknown,
  context: { selector: string; name?: string }
): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.code === 'bot_name_taken' || error.message === 'bot_name_taken') {
    const label = context.name ? ` "${context.name}"` : ''
    return rewriteClientError(error, 'bot_name_taken', `A bot named${label} already exists.`)
  }
  if (error.code === 'bot_not_found' || error.message === 'bot_not_found') {
    return rewriteClientError(
      error,
      'bot_not_found',
      `Bot "${context.selector}" not found. Run 'orca bot list' to see available bots.`
    )
  }
  if (error.code === 'invalid_argument' && /unrecognized key.*setupEdit/i.test(error.message)) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'The host running this bot is on an older Orca build that does not support validated bot setup edits yet. Update Orca on that host and try again.'
    )
  }
  if (error.code === 'invalid_argument' && /unrecognized key.*name/i.test(error.message)) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'The host running this bot is on an older Orca build that does not support renaming bots through the CLI yet. Update Orca on that host and try again.'
    )
  }
  if (error.code === 'method_not_found') {
    return new RuntimeClientError(
      'incompatible_runtime',
      'The host running this bot is on an older Orca build that does not support updating bots through the CLI yet. Update Orca on that host and try again.'
    )
  }
  return error
}

export function buildBotSetResultEnvelope<TResult extends { bot: Bot }>(
  response: RuntimeRpcSuccess<TResult>,
  previousBot: Bot,
  updatedBot: Bot,
  options?: { avatarUpdated?: boolean }
): RuntimeRpcSuccess<TResult & BotSetCommandResult> {
  const changed =
    Boolean(options?.avatarUpdated) ||
    updatedBot.name !== previousBot.name ||
    !sameBotAgentSetup(previousBot, updatedBot) ||
    updatedBot.avatar !== previousBot.avatar ||
    updatedBot.avatarRevision !== previousBot.avatarRevision
  return {
    ...response,
    result: {
      ...response.result,
      bot: updatedBot,
      botId: updatedBot.id,
      previousName: previousBot.name,
      name: updatedBot.name,
      changed
    }
  }
}

export function buildBotSetNoopEnvelope(
  listResponse: RuntimeRpcSuccess<BotsListResult>,
  bot: Bot
): RuntimeRpcSuccess<BotSetCommandResult> {
  return {
    id: listResponse.id,
    ok: true,
    result: {
      bot,
      botId: bot.id,
      previousName: bot.name,
      name: bot.name,
      changed: false
    },
    _meta: listResponse._meta
  }
}

function formatBotSetupSummary(updated: Bot): string {
  const model = updated.launch?.model ?? 'the default model'
  const effort = updated.launch?.options?.effort
  return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
}

export function formatBotSetOutput(
  result: BotSetCommandResult,
  options: { hasNameFlag: boolean; hasSetupFlags: boolean; hasAvatarFlag?: boolean }
): string {
  const lines: string[] = []
  if (options.hasNameFlag) {
    const nameLine =
      result.name !== result.previousName
        ? `Updated bot "${result.previousName}" to "${result.name}".`
        : `Bot "${result.name}" is already named "${result.name}".`
    lines.push(
      options.hasSetupFlags ? `${nameLine} ${formatBotSetupSummary(result.bot)}` : nameLine
    )
  } else if (options.hasSetupFlags) {
    lines.push(formatBotSetupSummary(result.bot))
  }
  if (options.hasAvatarFlag) {
    lines.push(`Set ${result.bot.name}'s picture.`)
  }
  return lines.join('\n')
}
