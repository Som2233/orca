import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotGroupRuntime from '../../../../../bots/bot-group-runtime'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { latestStructuredAgentSessionUserItem } from '../../../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { CONTINUED_IN_NEW_HOME_ROW_PREFIX } from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { agentSessionHostStatusBody } from '../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { BOT_HOME_NAME } from '../../../../../../shared/bots/bot-home-of'
import { botRequestCardOf } from '../../../../../../shared/bots/bot-request-card'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  cards,
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  journals,
  memoryBotItemsRemote,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'

const OPS_CHAT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const DOCS_LEGACY_DELEGATED = '88888888-8888-4888-8888-888888888888'
const DOCS_HUMAN_PRIVATE_LEGACY = '12121212-1212-4121-8121-121212121212'
const DOCS_RETIRED_HOME_NEW_CHAT = '34343434-3434-4343-8343-343434343434'
const DOCS_RETIRED_HOME_NAMED = '56565656-5656-4565-8565-565656565656'

vi.mock('../../../../../bots/bot-group-runtime', async (original) => {
  const actual = await original<typeof BotGroupRuntime>()
  return {
    ...actual,
    runtimeBotGroups: () => ({
      peerScope: vi.fn(),
      assertPeerScope: () => {},
      noteMailed: () => {},
      store: { memberOf: () => null }
    })
  }
})
vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

function lastCardRefusal(): string | undefined {
  const latest = cards.at(-1)
  if (!latest || typeof latest.body !== 'object' || latest.body === null) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture captures botRequestCardBody payloads.
  return botRequestCardOf(latest.body as AgentJournalItemBody)?.refusal
}

async function expectRpcErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? Reflect.get(error, 'code')
        : undefined
    expect(code).toBe(expectedCode)
    return
  }
  throw new Error(`Expected RPC error with code "${expectedCode}"`)
}

function mailNoticeItem(itemId: string, messageId: string): AgentJournalRenderItem {
  return message(itemId, {
    from: {
      orchestration: {
        message: 'mail-notice',
        messages: [{ messageId, from: `orca_session_id:${RANGER_THREAD}` }]
      }
    }
  })
}

function seedHost(options?: {
  recordOverrides?: ReadonlyMap<
    string,
    Partial<{ conversationName: string; conversationNameSource: 'user' }>
  >
  unreadableJournals?: ReadonlySet<string>
}): void {
  const allIds = [
    RANGER_THREAD,
    RANGER_CHAT,
    DOCS_CHAT,
    DOCS_THREAD,
    DOCS_REQUEST,
    DOCS_LEGACY_DELEGATED,
    DOCS_HUMAN_PRIVATE_LEGACY,
    DOCS_RETIRED_HOME_NEW_CHAT,
    DOCS_RETIRED_HOME_NAMED,
    OPS_CHAT,
    WORKER
  ]
  const records = new Map(
    allIds.map((id) => {
      const override = options?.recordOverrides?.get(id)
      const base = botChat('Chat', id).record
      return [id, override ? { ...base, ...override } : base]
    })
  )
  const host = {
    hasSession: (id: string) => records.has(id),
    publishBackgroundTasks: () => {},
    journalReads: async (id: string) => {
      if (options?.unreadableJournals?.has(id)) {
        throw new Error(`journal_unreadable:${id}`)
      }
      const items = journals[id] ?? []
      return {
        promptItem: async (end: 'first' | 'last') =>
          latestStructuredAgentSessionUserItem(end === 'first' ? items.toReversed() : items),
        visitItems: async (
          filter: { kinds: readonly AgentJournalItemBody['kind'][]; signal?: AbortSignal },
          visit: (
            itemId: string,
            sequence: number,
            body: AgentJournalItemBody,
            attribution: unknown,
            item: AgentJournalRenderItem
          ) => void
        ) => {
          for (const item of items) {
            filter.signal?.throwIfAborted()
            if (filter.kinds.includes(item.body.kind)) {
              visit(item.itemId, item.sequence, item.body, item, item)
            }
          }
        }
      }
    },
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()]
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing and journal provenance read only these host methods.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

describe('primary bot follow-up adversarial policy checks (M-01, M-02, m-01)', () => {
  const harness = createOrchestrationRpcHarness()
  const baseSessions = { ranger: [...sessionsOf.ranger!], docs: [...sessionsOf.docs!] }
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    mail.bots[1]!.chatSessionId = DOCS_CHAT
    mail.bots.push(makeTestBot({ id: 'ops', name: 'Ops', chatSessionId: OPS_CHAT }))
    sessionsOf.ranger = [...baseSessions.ranger]
    sessionsOf.docs = [
      ...baseSessions.docs,
      DOCS_LEGACY_DELEGATED,
      DOCS_HUMAN_PRIVATE_LEGACY,
      DOCS_RETIRED_HOME_NEW_CHAT,
      DOCS_RETIRED_HOME_NAMED
    ]
    sessionsOf.ops = [OPS_CHAT]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readRuntimePrimaryBotId reads primaryBotId only.
    const primaryUiState = { primaryBotId: 'ranger' } as ReturnType<typeof mail.runtime.getUIState>
    vi.spyOn(mail.runtime, 'getUIState').mockReturnValue(primaryUiState)
    seedHost()
  })

  afterEach(() => {
    Object.assign(sessionsOf, baseSessions)
    delete sessionsOf.ops
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('enforces cross-bot Depth-1 ahead of statusNoteInstead for child bots, workers, and primary bot while preserving same-bot status notes (M-01)', async () => {
    const items = BotItemsStore.open(':memory:')
    try {
      vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
      vi.spyOn(mail.runtime.botItems, 'chatRootOf').mockImplementation((id) => id)
      const opsItem = items.get(
        items.add(
          {
            ownerBotId: 'ops',
            chatId: OPS_CHAT,
            source: { kind: 'home', title: null },
            title: 'Ops rollout',
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: 'ops', chatId: OPS_CHAT }
        ).uid
      )!
      const docsItem = items.get(
        items.add(
          {
            ownerBotId: 'docs',
            chatId: DOCS_THREAD,
            source: { kind: 'thread', title: null },
            title: 'Docs edit',
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: 'docs', chatId: DOCS_THREAD }
        ).uid
      )!
      const rangerItem = items.get(
        items.add(
          {
            ownerBotId: 'ranger',
            chatId: RANGER_THREAD,
            source: { kind: 'thread', title: null },
            title: 'Ranger coordination',
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD }
        ).uid
      )!
      const commentCount = (uid: string) =>
        items.events(uid, 0, 50).filter((event) => event.kind === 'commented').length

      // 1) Child bot cross-bot --type status with target --item, own --item, auto open item, and --chat new
      for (const params of [
        { to: 'bot:Ops', item: String(opsItem.number), type: 'status', subject: 'Ops item status' },
        {
          to: 'bot:Ops',
          item: String(docsItem.number),
          type: 'status',
          subject: 'Own item status'
        },
        { to: 'bot:Ops', type: 'status', subject: 'Auto open item status' },
        { to: 'bot:Ops', chat: 'new', type: 'status', subject: 'New chat status' }
      ]) {
        cards.length = 0
        await expectRpcErrorCode(mail.send(DOCS_THREAD, params), 'depth_cap_exceeded')
        expect(lastCardRefusal()).toBe('depth_cap_exceeded')
      }

      // 2) Worker cross-bot --type status with --item -> depth_cap_exceeded
      const run = mail.db.createRun({
        objective: 'Ranger worker run',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: testOrcaSessionId(RANGER_THREAD)
      })
      const task = mail.db.createTask({ runId: run.id, spec: 'worker task' })
      mail.db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `orca_session_id:${WORKER}`,
        creator: { kind: 'session', orcaSessionId: testOrcaSessionId(RANGER_THREAD) },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      await expectRpcErrorCode(
        mail.send(WORKER, {
          to: 'bot:Ops',
          item: String(opsItem.number),
          type: 'status',
          subject: 'Worker cross-bot status'
        }),
        'depth_cap_exceeded'
      )

      // 3) Primary bot cross-bot --type status (--chat new, --chat <id>, --item, and bare)
      await mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: 'new',
        type: 'question',
        subject: 'Start delegated chat',
        body: 'Begin work'
      })
      for (const params of [
        { to: 'bot:Docs', chat: 'new', type: 'status', subject: 'Primary new chat status' },
        {
          to: 'bot:Docs',
          chat: DOCS_REQUEST,
          type: 'status',
          subject: 'Primary delegated chat status'
        },
        {
          to: 'bot:Docs',
          item: String(docsItem.number),
          type: 'status',
          subject: 'Primary target item status'
        },
        {
          to: 'bot:Docs',
          item: String(rangerItem.number),
          type: 'status',
          subject: 'Primary own item status'
        },
        { to: 'bot:Docs', type: 'status', subject: 'Primary default status' }
      ]) {
        cards.length = 0
        await expectRpcErrorCode(mail.send(RANGER_THREAD, params), 'invalid_delegation_type')
        expect(lastCardRefusal()).toBe('invalid_delegation_type')
      }
      expect(commentCount(opsItem.uid)).toBe(0)
      expect(commentCount(docsItem.uid)).toBe(0)
      expect(commentCount(rangerItem.uid)).toBe(0)

      // 4) Same-bot --type status remains unaffected and records on own item
      const ownNote = await mail.sent(RANGER_THREAD, {
        to: 'bot:Ranger',
        item: String(rangerItem.number),
        type: 'status',
        subject: 'Same-bot progress note'
      })
      expect(ownNote.recorded).toMatchObject({ item: rangerItem.number, bot: 'Ranger' })
      expect(commentCount(rangerItem.uid)).toBe(1)

      // 5) Same-bot --chat new --type status gives non-misleading guidance under primary policy
      await expect(
        mail.send(RANGER_THREAD, {
          to: 'bot:Ranger',
          chat: 'new',
          type: 'status',
          subject: 'Self new chat status'
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringMatching(/--type question \(or --type handoff on your own bot\)/)
      })
    } finally {
      items.dispose()
    }
  })

  it('rejects human private chats, retired Home Chats, and unreadable journals for pre-patch records while allowing genuine pre-patch delegated chats (M-02)', async () => {
    const seedLegacyRequest = (msgId: string, chatId: string, rootKey: string) => {
      const legacyMsg = mail.db.insertMessage({
        id: msgId,
        from: `orca_session_id:${RANGER_THREAD}`,
        to: `orca_session_id:${chatId}`,
        subject: 'Historical task',
        body: 'Run check',
        type: 'question'
      })
      mail.db.db
        .prepare(
          `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
           VALUES (?, ?, 'ranger', 'docs', 'question', 1, ?)`
        )
        .run(
          legacyMsg.id,
          rootKey,
          JSON.stringify({
            fromBotId: 'ranger',
            fromBotName: 'Ranger',
            toBotId: 'docs',
            toBotName: 'Docs',
            purpose: 'question',
            depth: 1,
            askers: [{ kind: 'owner' }],
            request: null,
            conversation: null
          })
        )
    }

    // 1) Human-started private chat that later received a pre-patch mail -> REFUSED
    seedLegacyRequest('msg_human_private_1', DOCS_HUMAN_PRIVATE_LEGACY, 'root-human-private')
    journals[DOCS_HUMAN_PRIVATE_LEGACY] = [
      message('human-turn-1'),
      mailNoticeItem('later-mail-notice', 'msg_human_private_1')
    ]
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_HUMAN_PRIVATE_LEGACY,
        type: 'question',
        subject: 'Try human private chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )
    expect(lastCardRefusal()).toBe('chat_not_owned_by_delegator')

    // 2) Retired Home Chat replaced by `orca bot new-chat` (CONTINUED_IN_NEW_HOME_ROW_PREFIX) -> REFUSED
    seedLegacyRequest('msg_retired_home_1', DOCS_RETIRED_HOME_NEW_CHAT, 'root-retired-home-1')
    journals[DOCS_RETIRED_HOME_NEW_CHAT] = [
      mailNoticeItem('retired-first', 'msg_retired_home_1'),
      {
        itemId: agentJournalItemKey({
          provider: 'orca',
          clientMessageId: `${CONTINUED_IN_NEW_HOME_ROW_PREFIX}cut-1`
        }),
        revision: 0,
        sequence: 99,
        observedAt: 99,
        body: agentSessionHostStatusBody('continued-in-new-home')
      }
    ]
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_RETIRED_HOME_NEW_CHAT,
        type: 'question',
        subject: 'Try retired new-chat Home',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )
    expect(lastCardRefusal()).toBe('chat_not_owned_by_delegator')

    // 3) Retired Home Chat still bearing the Home user name (`bearsBotHomeName`) -> REFUSED
    seedLegacyRequest('msg_retired_home_2', DOCS_RETIRED_HOME_NAMED, 'root-retired-home-2')
    journals[DOCS_RETIRED_HOME_NAMED] = [
      mailNoticeItem('retired-named-first', 'msg_retired_home_2')
    ]
    seedHost({
      recordOverrides: new Map([
        [
          DOCS_RETIRED_HOME_NAMED,
          { conversationName: BOT_HOME_NAME, conversationNameSource: 'user' }
        ]
      ])
    })
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_RETIRED_HOME_NAMED,
        type: 'handoff',
        subject: 'Try retired Home bearing Home name',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )

    // 4) Unreadable journal fails closed even for a matching pre-patch row -> REFUSED
    seedLegacyRequest('msg_legacy_new_1', DOCS_LEGACY_DELEGATED, 'root-legacy-1')
    journals[DOCS_LEGACY_DELEGATED] = [mailNoticeItem('prompt-legacy-1', 'msg_legacy_new_1')]
    seedHost({ unreadableJournals: new Set([DOCS_LEGACY_DELEGATED]) })
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_LEGACY_DELEGATED,
        type: 'question',
        subject: 'Fail closed when journal unreadable',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )

    // 5) Genuine pre-patch primary --chat new delegated chat with readable mail-notice first prompt -> ALLOWED
    seedHost()
    const allowed = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: `chat:${DOCS_LEGACY_DELEGATED}`,
      type: 'handoff',
      subject: 'Valid pre-patch follow-up',
      body: 'Proceed'
    })
    expect(allowed.message.to_handle).toBe(`orca_session_id:${DOCS_LEGACY_DELEGATED}`)
  })

  it('trims --chat whitespace safely and emits Not sent to refusal cards for bot_chat_not_found and bot_not_found (m-01)', async () => {
    const initial = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: '  new  ',
      type: 'question',
      subject: 'Trimmed new chat',
      body: 'Start'
    })
    expect(initial.message.to_handle).toBe(`orca_session_id:${DOCS_REQUEST}`)

    const trimmedFollow = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: `  chat:${DOCS_REQUEST}  `,
      type: 'question',
      subject: 'Trimmed follow-up',
      body: 'Continue'
    })
    expect(trimmedFollow.message.to_handle).toBe(`orca_session_id:${DOCS_REQUEST}`)

    cards.length = 0
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: '   ',
        type: 'question',
        subject: 'Blank chat flag',
        body: 'Must fail'
      }),
      'bot_chat_not_found'
    )
    expect(lastCardRefusal()).toBe('bot_chat_not_found')

    cards.length = 0
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: '00000000-0000-4000-8000-000000000000',
        type: 'question',
        subject: 'Missing chat',
        body: 'Must fail'
      }),
      'bot_chat_not_found'
    )
    expect(lastCardRefusal()).toBe('bot_chat_not_found')

    cards.length = 0
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:GhostBot',
        chat: 'new',
        type: 'question',
        subject: 'Missing bot',
        body: 'Must fail'
      }),
      'bot_not_found'
    )
    expect(lastCardRefusal()).toBe('bot_not_found')
    const latestBody = cards.at(-1)?.body
    expect(typeof latestBody === 'object' && latestBody !== null).toBe(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture captures botRequestCardBody payloads.
    const latestCard = botRequestCardOf(latestBody as AgentJournalItemBody)
    expect(latestCard).toMatchObject({ toBotName: 'GhostBot', refusal: 'bot_not_found' })
  })
})
