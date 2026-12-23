import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { BotItemWriter } from './bots-items-caller'
import { writeResult } from './bots-items-write-support'

const recordedCardAppends = vi.hoisted((): string[] => [])

vi.mock('../../orca-chat-card', () => ({
  appendOrcaChatCard: async (sessionId: string) => {
    recordedCardAppends.push(sessionId)
    return true
  }
}))

const HOME_SESSION = '00000000-0000-4000-8000-000000000001'
const AUTO_RUN_A = '00000000-0000-4000-8000-000000000002'
const AUTO_RUN_B = '00000000-0000-4000-8000-000000000003'

const TEST_BOT: Bot = {
  id: 'bot-assistant',
  name: 'Assistant',
  hostId: 'local',
  folder: 'assistant',
  folderWorkspaceId: 'folder-assistant',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: HOME_SESSION,
  linear: null,
  github: null,
  createdAt: 1_000,
  updatedAt: 1_000
}

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  recordedCardAppends.length = 0
  const fn = cleanup
  cleanup = null
  await fn?.()
})

async function createStoreHarness(chatRootOf: (sessionId: string) => string = (id) => id) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-write-support-'))
  const store = BotItemsStore.open(join(dir, 'items.sqlite'))
  cleanup = async () => {
    store.dispose()
    await rm(dir, { recursive: true, force: true })
  }

  const sendOwedMail = vi.fn(async () => {})
  const runtime =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests writeResult mirror logic with a real BotItemsStore and minimal runtime ports.
    {
      bots: { list: () => [TEST_BOT] },
      botItems: {
        store: () => store,
        chatRootOf,
        numbers: { saw: () => {} },
        changed: () => {},
        views: async (
          records: readonly { uid: string; number: number; title: string; chatId: string }[]
        ) =>
          records.map((record) =>
            makeTestBotItem(record.number, {
              uid: record.uid,
              title: record.title,
              status: 'needs_you',
              chat: { id: record.chatId, kind: 'automation', title: 'Nightly Check' }
            })
          ),
        sendOwedMail
      },
      isWorkspaceNotificationMuted: () => false,
      dispatchOwnerNotice: () => {},
      requireStore: () => ({ getSettings: () => ({ notifications: {} }) })
    } as unknown as OrcaRuntimeService

  return { store, runtime, sendOwedMail }
}

function makeAutomationWriter(sessionId: string): BotItemWriter {
  return {
    bot: TEST_BOT,
    sessionId,
    actor: { kind: 'bot', botId: TEST_BOT.id, chatId: sessionId },
    source: { kind: 'automation', title: 'Nightly Check' },
    actsForAccounts: []
  }
}

describe('writeResult automation needs_you Home Chat mirroring', () => {
  it('mirrors a same-run automation needs_you ask once to Home Chat', async () => {
    const { store, runtime } = await createStoreHarness()
    const writerA = makeAutomationWriter(AUTO_RUN_A)
    const added = store.add(
      {
        ownerBotId: TEST_BOT.id,
        chatId: AUTO_RUN_A,
        source: { kind: 'automation', title: 'Nightly Check' },
        title: 'Review nightly build',
        status: 'working',
        links: []
      },
      writerA.actor
    )
    const outcome = store.set(
      added.uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Retry nightly build?', options: [{ label: 'Yes' }] }] }
      },
      writerA.actor
    )

    await writeResult({ runtime }, outcome, writerA)

    expect(recordedCardAppends).toEqual([AUTO_RUN_A, HOME_SESSION])
  })

  it('does not mirror to Home Chat when a different automation run updates an existing automation item', async () => {
    const { store, runtime } = await createStoreHarness()
    const writerA = makeAutomationWriter(AUTO_RUN_A)
    const writerB = makeAutomationWriter(AUTO_RUN_B)
    const added = store.add(
      {
        ownerBotId: TEST_BOT.id,
        chatId: AUTO_RUN_A,
        source: { kind: 'automation', title: 'Nightly Check' },
        title: 'Review nightly build',
        status: 'working',
        links: []
      },
      writerA.actor
    )
    const outcome = store.set(
      added.uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Escalate build failure?', options: [{ label: 'Yes' }] }] }
      },
      writerB.actor
    )

    await writeResult({ runtime }, outcome, writerB)

    // Cross-run writes deliver owed mail through sendOwedMail; writeResult must not double-write Home Chat.
    expect(recordedCardAppends).toEqual([AUTO_RUN_B])
  })

  it('does not mirror when chatRootOf(homeSession) equals the writer root chat', async () => {
    const { store, runtime } = await createStoreHarness((sessionId) =>
      sessionId === HOME_SESSION ? AUTO_RUN_A : sessionId
    )
    const writerA = makeAutomationWriter(AUTO_RUN_A)
    const added = store.add(
      {
        ownerBotId: TEST_BOT.id,
        chatId: AUTO_RUN_A,
        source: { kind: 'automation', title: 'Nightly Check' },
        title: 'Review nightly build',
        status: 'working',
        links: []
      },
      writerA.actor
    )
    const outcome = store.set(
      added.uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Continue run?', options: [{ label: 'Yes' }] }] }
      },
      writerA.actor
    )

    await writeResult({ runtime }, outcome, writerA)

    expect(recordedCardAppends).toEqual([AUTO_RUN_A])
  })
})
