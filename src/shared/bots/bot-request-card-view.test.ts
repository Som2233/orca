import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BOT_REQUEST_CARD_COPY,
  botRequestCardView,
  botRequestRefusalCopyKey,
  formatInlineBotRequestReason,
  type BotRequestCardSay
} from './bot-request-card-view'
import {
  BOT_REQUEST_CARD_PRESENTATION,
  BotRequestCardSchema,
  type BotRequestCard
} from './bot-request-card'
import { nativeChatBotUpdateLine } from '../native-chat/transcript/bot-chat/native-chat-bot-update-line'
import type { NativeChatMessage } from '../native-chat/native-chat-types'

const englishSay: BotRequestCardSay = (id, values) => {
  const template: string = BOT_REQUEST_CARD_COPY[id]
  return values?.bot !== undefined ? template.replaceAll('{{bot}}', String(values.bot)) : template
}

const EMPTY_READING = { outcome: null, answer: null } as const

function loadJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8'))
}

function readNested(root: unknown, path: readonly string[]): Record<string, string> {
  let cursor: unknown = root
  for (const key of path) {
    if (typeof cursor !== 'object' || cursor === null || !(key in cursor)) {
      throw new Error(`Missing locale path ${path.join('.')}`)
    }
    cursor = Reflect.get(cursor, key)
  }
  if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
    throw new Error(`Expected string record at ${path.join('.')}`)
  }
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(cursor)) {
    if (typeof value === 'string') {
      result[key] = value
    }
  }
  return result
}

describe('botRequestCardView refusal mapping and i18n catalogs', () => {
  it.each([
    ['depth_cap_exceeded', 'depthCapExceeded'],
    ['primary_delegation_policy', 'primaryDelegationPolicy'],
    ['chat_not_owned_by_delegator', 'chatNotOwnedByDelegator'],
    ['invalid_delegation_type', 'invalidDelegationType'],
    ['bot_paused', 'paused'],
    ['bots_disabled', 'botsOff'],
    ['bot_chat_not_found', 'chatNotFound'],
    ['bot_not_found', 'botNotFound'],
    ['bot_request_type', 'invalidRequestType'],
    ['bot_request_worker', 'workerNotAllowed'],
    ['bot_self', 'sameChat'],
    ['surface_lock_conflict', 'surfaceLockConflict'],
    ['l1_anchor_mandate_exceeded', 'mandateExceeded'],
    ['max_reassignments_reached', 'maxReassignmentsReached'],
    ['multiple_exclusive_resources', 'multipleExclusiveResources'],
    ['unknown_future_refusal', 'couldNotTake'],
    [undefined, 'couldNotTake']
  ] as const)('maps refusal code %s to copy key %s', (code, expectedKey) => {
    expect(botRequestRefusalCopyKey(code)).toBe(expectedKey)
    const card: BotRequestCard = {
      toBotId: 'bot-worker',
      toBotName: 'WorkerBot',
      purpose: 'question',
      subject: 'Run audit',
      ...(code ? { refusal: code } : {})
    }
    const parsed = BotRequestCardSchema.safeParse(card)
    expect(parsed.success).toBe(true)

    const view = botRequestCardView(card, EMPTY_READING, '', englishSay)
    expect(view.sent).toBe(false)
    expect(view.badge).toBe('failed')
    expect(view.heading).toBe('Not sent to')
    expect(view.line).toBe(englishSay(expectedKey, { bot: 'WorkerBot' }))
  })

  it('strips both ASCII and CJK trailing full stops for inline refusal display', () => {
    expect(formatInlineBotRequestReason('Bots are off.')).toBe('Bots are off')
    expect(formatInlineBotRequestReason('目标会话并非由主 Bot 发起委派，已拦截。')).toBe(
      '目标会话并非由主 Bot 发起委派，已拦截'
    )
    expect(formatInlineBotRequestReason('已暂停')).toBe('已暂停')
  })

  it('formats refused bot-request fold summaries with notSentTo and the refusal reason', () => {
    const message: NativeChatMessage = {
      id: 'item-refused-1',
      role: 'system',
      source: 'transcript',
      timestamp: 1_700_000_000_000,
      blocks: [
        {
          type: 'text',
          text: 'Not sent to WorkerBot: Follow up',
          presentation: BOT_REQUEST_CARD_PRESENTATION,
          botRequest: {
            toBotId: 'bot-worker',
            toBotName: 'WorkerBot',
            purpose: 'handoff',
            subject: 'Follow up',
            refusal: 'chat_not_owned_by_delegator'
          }
        }
      ]
    }
    const summary = nativeChatBotUpdateLine(message, (_key, fallback) => fallback)
    expect(summary.mark).toBe('request')
    expect(summary.line).toBe(
      "Not sent to WorkerBot · Target chat wasn't delegated by the primary bot"
    )
  })

  it('provides complete en, zh, and zh-Hant entries across desktop and mobile catalogs', () => {
    const allKeys = Object.keys(BOT_REQUEST_CARD_COPY)
    const catalogs = [
      {
        label: 'desktop en',
        entries: readNested(loadJson('src/renderer/src/i18n/locales/en.json'), [
          'components',
          'native-chat',
          'botRequest'
        ])
      },
      {
        label: 'desktop zh',
        entries: readNested(loadJson('src/renderer/src/i18n/locales/zh.json'), [
          'components',
          'native-chat',
          'botRequest'
        ])
      },
      {
        label: 'desktop zh-Hant',
        entries: readNested(loadJson('src/renderer/src/i18n/locales/zh-Hant.json'), [
          'components',
          'native-chat',
          'botRequest'
        ])
      },
      {
        label: 'mobile request en',
        entries: readNested(loadJson('mobile/src/i18n/locales/en.json'), [
          'chat',
          'botCards',
          'request'
        ])
      },
      {
        label: 'mobile request zh',
        entries: readNested(loadJson('mobile/src/i18n/locales/zh.json'), [
          'chat',
          'botCards',
          'request'
        ])
      },
      {
        label: 'mobile request zh-Hant',
        entries: readNested(loadJson('mobile/src/i18n/locales/zh-Hant.json'), [
          'chat',
          'botCards',
          'request'
        ])
      },
      {
        label: 'mobile botRequest en',
        entries: readNested(loadJson('mobile/src/i18n/locales/en.json'), [
          'components',
          'native-chat',
          'botRequest'
        ])
      },
      {
        label: 'mobile botRequest zh',
        entries: readNested(loadJson('mobile/src/i18n/locales/zh.json'), [
          'components',
          'native-chat',
          'botRequest'
        ])
      },
      {
        label: 'mobile botRequest zh-Hant',
        entries: readNested(loadJson('mobile/src/i18n/locales/zh-Hant.json'), [
          'components',
          'native-chat',
          'botRequest'
        ])
      }
    ]

    for (const { label, entries } of catalogs) {
      for (const key of allKeys) {
        expect(entries[key], `${label} missing ${key}`).toBeTruthy()
        if (label.includes('zh')) {
          expect(entries[key], `${label} ${key} must be localized in Chinese`).toMatch(
            /[\u4e00-\u9fff]/
          )
        }
      }
    }
  })
})
