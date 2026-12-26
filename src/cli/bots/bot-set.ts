import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'
import {
  applyPrimaryBotFlag,
  clearPrimaryBotWithoutTarget,
  formatBotPrimaryStatusLine,
  parseBotSetPrimaryFlags,
  stripHostBotFields
} from './bot-set-primary'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseOptionalBotSetSetupEdit(
  flags: Map<string, string | boolean>
): BotSetupEdit | undefined {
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

function formatSetupEditSummary(updated: Bot): string {
  const model = updated.launch?.model ?? 'the default model'
  const effort = updated.launch?.options?.effort
  return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const primaryAction = parseBotSetPrimaryFlags(flags)
    const setupEdit = parseOptionalBotSetSetupEdit(flags)
    if (setupEdit === undefined && primaryAction === undefined) {
      invalid('Pass --agent, --model, --effort, --primary, --clear-primary, or a combination.')
    }
    if (setupEdit === undefined && primaryAction === 'clear' && !flags.has('bot')) {
      await clearPrimaryBotWithoutTarget(client, json)
      return
    }
    const foundBot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    let updateResponse: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>> | undefined
    if (setupEdit !== undefined) {
      const botToken = !client.isRemote ? readInjectedBotToken() : undefined
      try {
        updateResponse = await callBots<{ bot: Bot }>(client, 'bots.update', {
          botId: foundBot.id,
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
    const finalBot = updateResponse ? updateResponse.result.bot : stripHostBotFields(foundBot)
    if (primaryAction === undefined) {
      printResult(updateResponse!, json, ({ bot: updated }) => formatSetupEditSummary(updated))
      return
    }
    const primaryOutcome = await applyPrimaryBotFlag(client, finalBot, primaryAction)
    const baseEnvelope = updateResponse ?? primaryOutcome.envelope
    printResult(
      {
        ...baseEnvelope,
        result: {
          ...(updateResponse ? updateResponse.result : { bot: finalBot }),
          primaryBotId: primaryOutcome.primaryBotId,
          previousPrimaryBotId: primaryOutcome.previousPrimaryBotId,
          isPrimary: primaryOutcome.isPrimary,
          primaryChanged: primaryOutcome.primaryChanged,
          changed: Boolean(updateResponse) || primaryOutcome.primaryChanged
        }
      },
      json,
      ({ bot: updated }) => {
        const lines: string[] = []
        if (updateResponse) {
          lines.push(formatSetupEditSummary(updated))
        }
        lines.push(formatBotPrimaryStatusLine(updated.name, primaryAction, primaryOutcome))
        return lines.join('\n')
      }
    )
  }
}
