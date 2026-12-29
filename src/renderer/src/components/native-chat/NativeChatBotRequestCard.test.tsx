// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatBotRequestCard } from './NativeChatBotRequestCard'
import type * as I18nModule from '@/i18n/i18n'
import type { Bot } from '../../../../shared/bot-types'
import type { BotRequestCard } from '../../../../shared/bots/bot-request-card'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'

type TestLocale = 'en' | 'zh' | 'zh-Hant'

const mocks: {
  bots: Bot[]
  locale: TestLocale
  catalogs: Record<TestLocale, Record<string, string>> | null
} = vi.hoisted(() => ({
  bots: [],
  locale: 'en',
  catalogs: null
}))

function readStringMap(value: unknown, label: string): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected object for ${label}`)
  }
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') {
      result[key] = entry
    }
  }
  return result
}

function readNestedObject(root: unknown, path: readonly string[]): unknown {
  let cursor: unknown = root
  for (const segment of path) {
    if (typeof cursor !== 'object' || cursor === null || !(segment in cursor)) {
      throw new Error(`Missing locale path ${path.join('.')}`)
    }
    cursor = Reflect.get(cursor, segment)
  }
  return cursor
}

function getLocaleCatalogs(): Record<TestLocale, Record<string, string>> {
  if (!mocks.catalogs) {
    const load = (file: string): Record<string, string> => {
      const parsed: unknown = JSON.parse(readFileSync(resolve(process.cwd(), file), 'utf8'))
      return readStringMap(
        readNestedObject(parsed, ['components', 'native-chat', 'botRequest']),
        file
      )
    }
    mocks.catalogs = {
      en: load('src/renderer/src/i18n/locales/en.json'),
      zh: load('src/renderer/src/i18n/locales/zh.json'),
      'zh-Hant': load('src/renderer/src/i18n/locales/zh-Hant.json')
    }
  }
  return mocks.catalogs
}

vi.mock('@/i18n/use-ui-language-revision', () => ({
  useUiLanguageRevision: () => 0
}))

vi.mock('@/i18n/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof I18nModule>()
  return {
    ...actual,
    translate: (
      key: string,
      fallback: string,
      values?: Record<string, string | number>
    ): string => {
      const prefix = 'components.native-chat.botRequest.'
      const shortKey = key.startsWith(prefix) ? key.slice(prefix.length) : null
      const template =
        (shortKey ? getLocaleCatalogs()[mocks.locale][shortKey] : undefined) ?? fallback
      if (!values) {
        return template
      }
      return Object.entries(values).reduce(
        (text, [name, val]) => text.replaceAll(`{{${name}}}`, String(val)),
        template
      )
    }
  }
})

vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => mocks.bots,
  openBotHomeTab: vi.fn()
}))

vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: vi.fn(() => Promise.resolve({ outcome: null, answer: null, mailIds: [] }))
}))

vi.mock('@/components/sidebar/workspace-card/activity/use-worktree-activity-status', () => ({
  useWorktreeActivityStatus: () => 'idle'
}))

vi.mock('./media/visuals/native-chat-visual-owner', () => ({
  useNativeChatVisualOwner: () => null
}))

const WORKER_BOT: Bot = makeTestBot({
  id: 'bot-worker',
  name: 'WorkerBot',
  agent: 'codex',
  folderWorkspaceId: 'folder-worker',
  chatSessionId: '11111111-1111-4111-8111-111111111111'
})

describe('NativeChatBotRequestCard refusal UX and localization', () => {
  beforeEach(() => {
    mocks.bots = [WORKER_BOT]
    mocks.locale = 'en'
  })

  afterEach(() => {
    cleanup()
  })

  it.each([
    [
      'zh',
      'primary_delegation_policy',
      '未发送给',
      '跨 Bot 委派需新建会话，或续发到主 Bot 发起的委派会话'
    ],
    ['zh', 'chat_not_owned_by_delegator', '未发送给', '目标会话并非由主 Bot 发起委派，已拦截'],
    ['zh', 'invalid_delegation_type', '未发送给', '当前跨 Bot 委派不支持此消息类型'],
    ['zh', 'depth_cap_exceeded', '未发送给', '已达跨 Bot 委派深度上限，仅主 Bot 可跨 Bot 委派'],
    [
      'zh-Hant',
      'primary_delegation_policy',
      '未傳送給',
      '跨 Bot 委派需新建對話，或續傳至主 Bot 發起的委派對話'
    ],
    ['zh-Hant', 'chat_not_owned_by_delegator', '未傳送給', '目標對話並非由主 Bot 發起委派，已攔截'],
    ['zh-Hant', 'invalid_delegation_type', '未傳送給', '目前的跨 Bot 委派不支援此訊息類型'],
    [
      'en',
      'chat_not_owned_by_delegator',
      'Not sent to',
      "Target chat wasn't delegated by the primary bot"
    ],
    [
      'en',
      'surface_lock_conflict',
      'Not sent to',
      "WorkerBot's resource is busy with another active task"
    ]
  ] as const)(
    'shows inline refusal reason in %s for %s and expands full details with subject',
    (locale, refusal, expectedHeading, expectedInlineReason) => {
      mocks.locale = locale
      const card: BotRequestCard = {
        toBotId: WORKER_BOT.id,
        toBotName: WORKER_BOT.name,
        purpose: 'handoff',
        subject: 'Follow-up rework pass',
        refusal
      }

      const { container } = render(
        <TooltipProvider>
          <NativeChatBotRequestCard
            card={card}
            cardId={`refusal-${locale}-${refusal}`}
            timestamp={1_700_000_000_000}
            fallback="Not sent to WorkerBot: Follow-up rework pass"
          />
        </TooltipProvider>
      )

      expect(screen.getByText(expectedHeading)).toBeTruthy()
      expect(screen.getByText('WorkerBot')).toBeTruthy()
      const inlineReason = container.querySelector('[data-bot-request-refusal-reason]')
      expect(inlineReason?.textContent).toContain(expectedInlineReason)
      expect(container.querySelector('[data-event-badge="failed"]')).toBeTruthy()

      // Expand row to verify both the full localized refusal sentence and the original subject show.
      const toggle = container.querySelector('button[aria-expanded="false"]')
      expect(toggle).toBeInstanceOf(HTMLButtonElement)
      if (toggle instanceof HTMLButtonElement) {
        fireEvent.click(toggle)
      }
      expect(screen.getByText('Follow-up rework pass')).toBeTruthy()
    }
  )

  it('gracefully handles historical unknown refusal codes and unlisted bots', () => {
    mocks.locale = 'zh'
    mocks.bots = []
    const card: BotRequestCard = {
      toBotId: 'bot-removed',
      toBotName: 'RemovedBot',
      purpose: 'question',
      subject: 'Legacy request',
      refusal: 'legacy_unrecognized_code'
    }

    const { container } = render(
      <TooltipProvider>
        <NativeChatBotRequestCard
          card={card}
          cardId="refusal-legacy-unlisted"
          timestamp={1_700_000_000_000}
          fallback="Not sent to RemovedBot: Legacy request"
        />
      </TooltipProvider>
    )

    expect(screen.getByText('未发送给')).toBeTruthy()
    expect(screen.getByText('RemovedBot')).toBeTruthy()
    const inlineReason = container.querySelector('[data-bot-request-refusal-reason]')
    expect(inlineReason?.textContent).toContain('RemovedBot 无法接收此请求')
  })
})
