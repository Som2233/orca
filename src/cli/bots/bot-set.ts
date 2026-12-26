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
  buildBotAvatarUploadParams,
  getAvatarFlag,
  mapBotAvatarUploadError,
  readBotAvatarPng
} from './bot-avatar-file'
import {
  assertBotNameAvailableInList,
  buildBotSetNoopEnvelope,
  buildBotSetResultEnvelope,
  formatBotSetOutput,
  mapBotSetUpdateError,
  parseBotSetNameFlag,
  resolveBotForSet
} from './bot-set-name'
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
  'bot set': async ({ flags, client, cwd, json }) => {
    const name = parseBotSetNameFlag(flags)
    const setupEdit = parseBotSetSetupEdit(flags)
    const avatarPath = getAvatarFlag(flags)
    const primaryAction = parseBotSetPrimaryFlags(flags)
    if (
      name === undefined &&
      setupEdit === undefined &&
      avatarPath === undefined &&
      primaryAction === undefined
    ) {
      invalid(
        'Nothing to update. Pass at least one of --name, --avatar, --agent, --model, --effort, --primary, or --clear-primary.'
      )
    }
    if (
      name === undefined &&
      setupEdit === undefined &&
      avatarPath === undefined &&
      primaryAction === 'clear' &&
      !flags.has('bot')
    ) {
      await clearPrimaryBotWithoutTarget(client, json)
      return
    }
    const selector = getRequiredStringFlag(flags, 'bot')
    const avatarPng = avatarPath !== undefined ? await readBotAvatarPng(avatarPath, cwd) : undefined
    const { listResponse, bot, bots } = await resolveBotForSet(client, selector)
    const renameRequested = name !== undefined && name !== bot.name
    if (renameRequested) {
      assertBotNameAvailableInList(bots, name, bot.id)
    }
    if (
      !renameRequested &&
      setupEdit === undefined &&
      avatarPng === undefined &&
      primaryAction === undefined
    ) {
      printResult(buildBotSetNoopEnvelope(listResponse, stripHostBotFields(bot)), json, (value) =>
        formatBotSetOutput(value, { hasNameFlag: true, hasSetupFlags: false, hasAvatarFlag: false })
      )
      return
    }
    let updateResult: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>> | undefined
    if (renameRequested || setupEdit !== undefined) {
      const botToken = !client.isRemote ? readInjectedBotToken() : undefined
      const updates: BotUpdateParams['updates'] = {
        ...(renameRequested ? { name } : {}),
        ...(setupEdit ? { setupEdit } : {})
      }
      try {
        updateResult = await callBots<{ bot: Bot }>(client, 'bots.update', {
          botId: bot.id,
          ...(botToken ? { botToken } : {}),
          updates
        })
      } catch (error) {
        throw mapBotSetUpdateError(error, { selector, name })
      }
    }
    let avatarResult: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>> | undefined
    if (avatarPng !== undefined) {
      try {
        avatarResult = await callBots<{ bot: Bot }>(
          client,
          'bots.avatar.upload',
          buildBotAvatarUploadParams(updateResult?.result.bot ?? bot, avatarPng)
        )
      } catch (error) {
        throw mapBotAvatarUploadError(error)
      }
    }
    const baseResponse = avatarResult ?? updateResult
    const plainBot = stripHostBotFields(bot)
    const finalBot = baseResponse ? baseResponse.result.bot : plainBot
    if (primaryAction === undefined) {
      printResult(
        buildBotSetResultEnvelope(baseResponse!, plainBot, finalBot, {
          avatarUpdated: avatarResult !== undefined
        }),
        json,
        (value) =>
          formatBotSetOutput(value, {
            hasNameFlag: name !== undefined,
            hasSetupFlags: setupEdit !== undefined,
            hasAvatarFlag: avatarResult !== undefined
          })
      )
      return
    }
    const primaryOutcome = await applyPrimaryBotFlag(client, finalBot, primaryAction)
    const baseEnvelope = baseResponse
      ? buildBotSetResultEnvelope(baseResponse, plainBot, finalBot, {
          avatarUpdated: avatarResult !== undefined
        })
      : buildBotSetNoopEnvelope(listResponse, finalBot)
    const envelopeMeta = baseResponse ?? primaryOutcome.envelope
    printResult(
      {
        ...envelopeMeta,
        result: {
          ...baseEnvelope.result,
          primaryBotId: primaryOutcome.primaryBotId,
          previousPrimaryBotId: primaryOutcome.previousPrimaryBotId,
          isPrimary: primaryOutcome.isPrimary,
          primaryChanged: primaryOutcome.primaryChanged,
          changed: baseEnvelope.result.changed || primaryOutcome.primaryChanged
        }
      },
      json,
      (value) => {
        const lines: string[] = []
        const baseText = formatBotSetOutput(value, {
          hasNameFlag: name !== undefined,
          hasSetupFlags: setupEdit !== undefined,
          hasAvatarFlag: avatarResult !== undefined
        })
        if (baseText) {
          lines.push(baseText)
        }
        lines.push(formatBotPrimaryStatusLine(value.bot.name, primaryAction, primaryOutcome))
        return lines.join('\n')
      }
    )
  }
}
