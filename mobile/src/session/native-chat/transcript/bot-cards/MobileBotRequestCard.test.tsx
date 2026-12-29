import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotRequestCard } from '../../../../../../src/shared/bots/bot-request-card'
import type { Translate } from '../../../../i18n/mobile-i18n'

type LocaleKey = 'en' | 'zh' | 'zh-Hant'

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

const MOBILE_LOCALES: Record<LocaleKey, Record<string, string>> = {
  en: loadRequestCatalog('src/i18n/locales/en.json'),
  zh: loadRequestCatalog('src/i18n/locales/zh.json'),
  'zh-Hant': loadRequestCatalog('src/i18n/locales/zh-Hant.json')
}

let activeLocale: LocaleKey = 'en'

const mockTranslate: Translate = (key, fallback, values) => {
  const prefix = 'chat.botCards.request.'
  const shortKey = key.startsWith(prefix) ? key.slice(prefix.length) : null
  const template = (shortKey ? MOBILE_LOCALES[activeLocale][shortKey] : undefined) ?? fallback
  if (!values || typeof values !== 'object') {
    return template
  }
  return Object.entries(values).reduce(
    (text, [name, val]) => text.replaceAll(`{{${name}}}`, String(val)),
    template
  )
}

vi.mock('lucide-react-native', () => ({
  Send: 'Send'
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    flatten: (s: unknown) => s
  }
}))

vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => mockTranslate
}))

vi.mock('../../../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({
    textPrimary: '#111111',
    textMuted: '#666666',
    statusRed: '#cc0000'
  })
}))

vi.mock('../../../../theme/themed-styles', () => ({
  themedStyleSheet: <T,>(factory: (colors: Record<string, string>) => T) => factory,
  useThemedStyles: <T,>(factory: (colors: Record<string, string>) => T) =>
    factory({ textPrimary: '#111111', textMuted: '#666666', statusRed: '#cc0000' })
}))

vi.mock('../../../../bots/core/host-bot-store', () => ({
  useHostBotStatus: () => null
}))

vi.mock('../../../../bots/hosts/use-host-bot-on-host', () => ({
  useHostBotOnHost: () => null
}))

vi.mock('../../../../bots/avatars/MobileBotAvatar', () => ({
  MobileBotAvatar: 'MobileBotAvatar'
}))

vi.mock('./mobile-bot-card-host', () => ({
  useMobileBotCardHost: () => null
}))

vi.mock('../messages/MobileNativeChatMessageTime', () => ({
  useMobileNativeChatMessageTimeLabel: () => null
}))

vi.mock('../kit/MobileNativeChatNotificationRow', () => ({
  NOTIFICATION_MARK: 16,
  MobileNativeChatNotificationRow: 'MobileNativeChatNotificationRow'
}))

vi.mock('../kit/MobileNativeChatDetailsSheet', () => ({
  useMobileNativeChatDetailsSheet: () => ({
    open: false,
    show: vi.fn(),
    close: vi.fn(),
    onAfterClose: vi.fn()
  }),
  MobileNativeChatDetailsSheet: 'MobileNativeChatDetailsSheet',
  MobileNativeChatSheetButton: 'MobileNativeChatSheetButton'
}))

import { MobileBotRequestCard } from './MobileBotRequestCard'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  activeLocale = 'en'
})

function renderCard(card: BotRequestCard, locale: LocaleKey) {
  activeLocale = locale
  act(() => {
    renderer = create(
      <MobileBotRequestCard card={card} cardId="card-1" timestamp={null} fontScale={1} />
    )
  })
  const row = renderer!.root.find((node) => String(node.type) === 'MobileNativeChatNotificationRow')
  const sheet = renderer!.root.find((node) => String(node.type) === 'MobileNativeChatDetailsSheet')
  return {
    rowTitle: String(row.props.title),
    rowPreview: String(row.props.preview ?? ''),
    sheetTitle: String(sheet.props.title)
  }
}

describe('MobileBotRequestCard refusal row titles (m-02)', () => {
  it.each([
    ['en', 'bot_self', 'Not sent to WorkerBot', 'Already in this chat', 'Couldn’t reach'],
    [
      'en',
      'primary_delegation_policy',
      'Not sent to WorkerBot',
      'Start a new chat or follow up in a chat delegated by the primary bot',
      'Couldn’t reach'
    ],
    [
      'zh',
      'chat_not_owned_by_delegator',
      '未发送给 WorkerBot',
      '目标会话并非由主 Bot 发起委派，已拦截',
      '无法联系'
    ],
    ['zh', 'bot_self', '未发送给 WorkerBot', '已在当前会话中，无需重复发送', '无法联系'],
    [
      'zh-Hant',
      'chat_not_owned_by_delegator',
      '未傳送給 WorkerBot',
      '目標對話並非由主 Bot 發起委派，已攔截',
      '無法聯絡'
    ],
    ['zh-Hant', 'bot_not_found', '未傳送給 WorkerBot', '找不到 WorkerBot', '無法聯絡']
  ] as const)(
    'shows local refusal heading (not couldNotReach) in %s for %s matching sheetTitle',
    (locale, refusal, expectedTitle, expectedPreview, forbiddenPrefix) => {
      const card: BotRequestCard = {
        toBotId: 'bot-worker',
        toBotName: 'WorkerBot',
        purpose: 'question',
        subject: 'Follow-up task',
        refusal
      }
      const rendered = renderCard(card, locale)
      expect(rendered.rowTitle).toBe(expectedTitle)
      expect(rendered.sheetTitle).toBe(expectedTitle)
      expect(rendered.rowTitle).not.toContain(forbiddenPrefix)
      expect(rendered.rowPreview).toBe(expectedPreview)
    }
  )

  it.each([
    ['en', 'Couldn’t reach RemoteBot', 'Wasn’t connected'],
    ['zh', '无法联系 RemoteBot', '未连接'],
    ['zh-Hant', '無法聯絡 RemoteBot', '未連線']
  ] as const)(
    'keeps couldNotReach title only for unreachable paired remote client asks in %s',
    (locale, expectedTitle, expectedPreview) => {
      const card: BotRequestCard = {
        toBotId: 'remote-bot',
        toBotName: 'RemoteBot',
        purpose: 'question',
        subject: 'Remote check',
        client: { installationId: 'peer-1', computer: 'Office Mac' }
      }
      const rendered = renderCard(card, locale)
      expect(rendered.rowTitle).toBe(expectedTitle)
      expect(rendered.rowPreview).toBe(expectedPreview)
    }
  )
})
