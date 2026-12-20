import type { Bot } from '../../shared/bot-types'
import { normalizePrimaryBotId } from '../../shared/bots/bot-primary'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { HostBot } from './bot'

export type BotSetPrimaryAction = 'set' | 'clear'

export type BotSetPrimaryOutcome = {
  envelope: RuntimeRpcSuccess<unknown>
  primaryBotId: string | null
  previousPrimaryBotId: string | null
  isPrimary: boolean
  primaryChanged: boolean
}

type UiGetResult = {
  ui?: {
    primaryBotId?: string | null
  }
}

const isUnsupportedPrimaryBotError = (error: unknown): boolean =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key.*primaryBotId/i.test(error.message)

function parseStrictBooleanSwitch(flags: Map<string, string | boolean>, name: string): boolean {
  if (!flags.has(name)) {
    return false
  }
  const raw = flags.get(name)
  if (raw === true) {
    return true
  }
  if (typeof raw !== 'string') {
    return false
  }
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'true' || normalized === '1') {
    return true
  }
  if (normalized === 'false' || normalized === '0') {
    return false
  }
  throw new RuntimeClientError('invalid_argument', `--${name} does not take a value.`)
}

export function parseBotSetPrimaryFlags(
  flags: Map<string, string | boolean>
): BotSetPrimaryAction | undefined {
  const setPrimary = parseStrictBooleanSwitch(flags, 'primary')
  const clearPrimary = parseStrictBooleanSwitch(flags, 'clear-primary')
  if (setPrimary && clearPrimary) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Cannot pass both --primary and --clear-primary.'
    )
  }
  if (setPrimary) {
    return 'set'
  }
  if (clearPrimary) {
    return 'clear'
  }
  return undefined
}

async function persistPrimaryBotId(
  client: HandlerContext['client'],
  primaryBotId: string | null
): Promise<RuntimeRpcSuccess<unknown>> {
  try {
    return await client.call('ui.set', { primaryBotId })
  } catch (error) {
    if (isUnsupportedPrimaryBotError(error)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The target host is on an older Orca build that does not support primary bot settings yet. Update Orca on that host and try again.'
      )
    }
    throw error
  }
}

export async function clearPrimaryBotWithoutTarget(
  client: HandlerContext['client'],
  json: boolean
): Promise<void> {
  const currentResponse = await client.call<UiGetResult>('ui.get')
  const previousPrimaryBotId = normalizePrimaryBotId(currentResponse.result.ui?.primaryBotId)
  let envelope: RuntimeRpcSuccess<unknown> = currentResponse
  let primaryChanged = false
  if (previousPrimaryBotId !== null) {
    envelope = await persistPrimaryBotId(client, null)
    primaryChanged = true
  }
  printResult(
    {
      ...envelope,
      result: {
        primaryBotId: null,
        previousPrimaryBotId,
        isPrimary: false,
        primaryChanged,
        changed: primaryChanged
      }
    },
    json,
    (result) => (result.primaryChanged ? 'Cleared the primary bot.' : 'No primary bot is set.')
  )
}

export async function applyPrimaryBotFlag(
  client: HandlerContext['client'],
  bot: Pick<Bot, 'id'>,
  action: BotSetPrimaryAction
): Promise<BotSetPrimaryOutcome> {
  const currentResponse = await client.call<UiGetResult>('ui.get')
  const previousPrimaryBotId = normalizePrimaryBotId(currentResponse.result.ui?.primaryBotId)
  const targetPrimaryId = normalizePrimaryBotId(bot.id)
  let envelope: RuntimeRpcSuccess<unknown> = currentResponse

  if (action === 'set') {
    if (previousPrimaryBotId === targetPrimaryId) {
      return {
        envelope,
        primaryBotId: targetPrimaryId,
        previousPrimaryBotId,
        isPrimary: true,
        primaryChanged: false
      }
    }
    envelope = await persistPrimaryBotId(client, targetPrimaryId)
    return {
      envelope,
      primaryBotId: targetPrimaryId,
      previousPrimaryBotId,
      isPrimary: true,
      primaryChanged: true
    }
  }

  if (previousPrimaryBotId === targetPrimaryId) {
    envelope = await persistPrimaryBotId(client, null)
    return {
      envelope,
      primaryBotId: null,
      previousPrimaryBotId,
      isPrimary: false,
      primaryChanged: true
    }
  }

  return {
    envelope,
    primaryBotId: previousPrimaryBotId,
    previousPrimaryBotId,
    isPrimary: false,
    primaryChanged: false
  }
}

export function formatBotPrimaryStatusLine(
  botName: string,
  action: BotSetPrimaryAction,
  outcome: Pick<BotSetPrimaryOutcome, 'primaryChanged'>
): string {
  if (action === 'set') {
    return outcome.primaryChanged
      ? `Set ${botName} as the primary bot.`
      : `${botName} is already the primary bot.`
  }
  return outcome.primaryChanged ? 'Cleared the primary bot.' : `${botName} is not the primary bot.`
}

export function stripHostBotFields(bot: HostBot): Bot {
  const {
    webhooks: _webhooks,
    threadReplies: _threadReplies,
    githubEvents2: _githubEvents2,
    githubWorkflows: _githubWorkflows,
    githubCiFinished: _githubCiFinished,
    cloudSignedOut: _cloudSignedOut,
    signInServer: _signInServer,
    ...plainBot
  } = bot
  return plainBot
}
