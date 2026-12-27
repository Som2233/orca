// `orca bot post --to owner`: proactive post to a bot's paired owner DM.
import { randomUUID } from 'node:crypto'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'
import { findBot } from './bot'

export type BotPostResult = {
  status: 'queued'
  source: 'lark' | 'telegram' | 'imessage'
  place: string
}

export const BOT_POST_HANDLERS: Record<string, CommandHandler> = {
  'bot post': async ({ flags, client, json, cwd }) => {
    if (getRequiredStringFlag(flags, 'to').trim().toLowerCase() !== 'owner') {
      throw new RuntimeClientError('invalid_argument', '--to must be owner')
    }
    const text = await readMessageText(flags, cwd, true)
    const selector = getPresentStringFlag(flags, 'bot')
    const m3GrantToken = getPresentStringFlag(flags, 'm3-grant-token')
    const rawSeverity = getPresentStringFlag(flags, 'severity')
    const severity =
      rawSeverity === 'L0' || rawSeverity === 'L1' || rawSeverity === 'L2' ? rawSeverity : undefined
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await client.call<BotPostResult>('connector.postOwner', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(m3GrantToken ? { m3GrantToken } : {}),
      ...(severity ? { severity } : {}),
      postId: randomUUID(),
      text
    })
    printResult(result, json, (value) => `Queued for ${value.place}.`)
  }
}
