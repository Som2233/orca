import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  botRequestCardView,
  formatInlineBotRequestReason
} from '../../../../../../src/shared/bots/bot-request-card-view'
import type { BotRequestCard } from '../../../../../../src/shared/bots/bot-request-card'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileBotRequestSay } from './mobile-bot-card-copy'

function loadRequestCatalog(relativePath: string): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8'))
  let cursor: unknown = parsed
  for (const segment of ['chat', 'botCards', 'request']) {
    if (typeof cursor !== 'object' || cursor === null || !(segment in cursor)) {
      throw new Error(`Missing path ${segment} in ${relativePath}`)
    }
    cursor = Reflect.get(cursor, segment)
  }
  if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
    throw new Error(`Expected object at chat.botCards.request in ${relativePath}`)
  }
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(cursor)) {
    if (typeof value === 'string') {
      result[key] = value
    }
  }
  return result
}

const MOBILE_LOCALES = {
  en: loadRequestCatalog('src/i18n/locales/en.json'),
  zh: loadRequestCatalog('src/i18n/locales/zh.json'),
  'zh-Hant': loadRequestCatalog('src/i18n/locales/zh-Hant.json')
}

function makeTranslator(locale: keyof typeof MOBILE_LOCALES): Translate {
  const catalog = MOBILE_LOCALES[locale]
  return (key, fallback, values) => {
    const prefix = 'chat.botCards.request.'
    const shortKey = key.startsWith(prefix) ? key.slice(prefix.length) : null
    const template = (shortKey ? catalog[shortKey] : undefined) ?? fallback
    if (!values || typeof values !== 'object') {
      return template
    }
    return Object.entries(values).reduce(
      (text, [name, val]) => text.replaceAll(`{{${name}}}`, String(val)),
      template
    )
  }
}

describe('mobileBotRequestSay refusal localization', () => {
  it.each([
    [
      'en',
      'primary_delegation_policy',
      'Not sent to',
      'Start a new chat or follow up in a chat delegated by the primary bot'
    ],
    [
      'zh',
      'primary_delegation_policy',
      '未发送给',
      '跨 Bot 委派需新建会话，或续发到主 Bot 发起的委派会话'
    ],
    ['zh', 'chat_not_owned_by_delegator', '未发送给', '目标会话并非由主 Bot 发起委派，已拦截'],
    ['zh', 'invalid_delegation_type', '未发送给', '当前跨 Bot 委派不支持此消息类型'],
    ['zh', 'depth_cap_exceeded', '未发送给', '已达跨 Bot 委派深度上限，仅主 Bot 可跨 Bot 委派'],
    ['zh-Hant', 'chat_not_owned_by_delegator', '未傳送給', '目標對話並非由主 Bot 發起委派，已攔截'],
    ['zh-Hant', 'invalid_delegation_type', '未傳送給', '目前的跨 Bot 委派不支援此訊息類型'],
    ['zh', 'legacy_unknown_code', '未发送给', 'WorkerBot 无法接收此请求']
  ] as const)(
    'renders localized mobile refusal copy in %s for %s',
    (locale, refusal, expectedHeading, expectedReason) => {
      const card: BotRequestCard = {
        toBotId: 'bot-worker',
        toBotName: 'WorkerBot',
        purpose: 'handoff',
        subject: 'Follow-up review',
        refusal
      }
      const view = botRequestCardView(
        card,
        { outcome: null, answer: null },
        '',
        mobileBotRequestSay(makeTranslator(locale))
      )
      expect(view.sent).toBe(false)
      expect(view.heading).toBe(expectedHeading)
      expect(formatInlineBotRequestReason(view.line)).toBe(expectedReason)
    }
  )
})
