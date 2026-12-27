import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type {
  BotCapabilitiesBundleProposeResult,
  BotCapabilitiesBundleShowResult
} from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleSchema } from '#shared/rpc-contract/bot-capabilities-params'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

async function resolveTarget(context: Pick<HandlerContext, 'flags' | 'client'>) {
  const selector = getPresentStringFlag(context.flags, 'bot')
  return {
    ...callerChat(),
    ...(selector ? { botId: (await findBot(context.client, selector)).id } : {})
  }
}

export function formatBotCapabilityBundleShow(result: BotCapabilitiesBundleShowResult): string {
  if (!result.record) {
    return `No SQLite capability bundle recorded for bot ${result.botId}.`
  }
  const activeMode = result.record.activeBundle?.toolkit.cliMode ?? 'none (not active)'
  const activeMandate = result.record.activeBundle?.policyAndProbes.maxMandateTier ?? 'none'
  const lines = [
    `Bot: ${result.botId}`,
    `Status: ${result.record.approvalStatus}`,
    `Active CLI mode: ${activeMode}`,
    `Active max mandate: ${activeMandate}`
  ]
  if (result.record.draftBundle) {
    lines.push(
      `Pending draft: cliMode=${result.record.draftBundle.toolkit.cliMode}, maxMandate=${result.record.draftBundle.policyAndProbes.maxMandateTier}`
    )
  }
  return lines.join('\n')
}

export const BOT_CAPABILITIES_BUNDLE_HANDLERS: Record<string, CommandHandler> = {
  'bot capabilities show': async ({ flags, client, json }) => {
    const result = await callBots<BotCapabilitiesBundleShowResult>(
      client,
      'bots.capabilities.show',
      await resolveTarget({ flags, client })
    )
    printResult(result, json, formatBotCapabilityBundleShow)
  },
  'bot capabilities propose': async ({ flags, client, cwd, json }) => {
    const filePath = resolve(cwd, getRequiredStringFlag(flags, 'bundle-file'))
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(await readFile(filePath, 'utf8'))
    } catch (error) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Failed to read JSON bundle file ${filePath}: ${errorMessage(error)}`
      )
    }
    const target = await resolveTarget({ flags, client })
    const normalizedInput =
      parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson) && target.botId
        ? {
            ...parsedJson,
            botId:
              'botId' in parsedJson && parsedJson.botId !== undefined
                ? parsedJson.botId
                : target.botId
          }
        : parsedJson
    const validated = BotCapabilityBundleSchema.safeParse(normalizedInput)
    if (!validated.success) {
      throw new RuntimeClientError(
        'invalid_argument',
        validated.error.issues[0]?.message ?? 'Invalid BotCapabilityBundle JSON.'
      )
    }
    const result = await callBots<BotCapabilitiesBundleProposeResult>(
      client,
      'bots.capabilities.propose',
      {
        ...target,
        botId: target.botId ?? validated.data.botId,
        bundle: validated.data
      }
    )
    printResult(
      result,
      json,
      (value) =>
        `Submitted capability bundle proposal ${value.approvalId} for bot ${value.botId} (${value.approvalStatus}).`
    )
  }
}
