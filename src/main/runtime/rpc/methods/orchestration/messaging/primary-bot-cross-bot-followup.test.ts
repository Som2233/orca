import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotGroupRuntime from '../../../../../bots/bot-group-runtime'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken,
  verifyCallerFencingAgainstLease
} from '../../../dispatch/caller-session-token-registry'
import { getWatchdogLease } from '../../../../../bots/execution-surface-provisioner'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { latestStructuredAgentSessionUserItem } from '../../../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  cards,
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'
import { botRequestCardOf } from '../../../../../../shared/bots/bot-request-card'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'

const DOCS_LEGACY_DELEGATED = '88888888-8888-4888-8888-888888888888'
const DOCS_OTHER_BOT_CHAT = '99999999-9999-4999-8999-999999999999'
const DOCS_AUTO_CHAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const DOCS_TEAMMATE_CHAT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const DOCS_WORKER_CHAT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const DOCS_MANUAL_MAILED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const OPS_CHAT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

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

function seedSessionHost(
  activeTurns: ReadonlyMap<string, string | null> = new Map(),
  options?: {
    recordOverrides?: ReadonlyMap<
      string,
      Partial<{ conversationName: string; conversationNameSource: 'user' }>
    >
    unreadableJournals?: ReadonlySet<string>
  }
): void {
  const allIds = [
    RANGER_THREAD,
    RANGER_CHAT,
    DOCS_CHAT,
    DOCS_THREAD,
    DOCS_REQUEST,
    DOCS_LEGACY_DELEGATED,
    DOCS_OTHER_BOT_CHAT,
    DOCS_AUTO_CHAT,
    DOCS_TEAMMATE_CHAT,
    DOCS_WORKER_CHAT,
    DOCS_MANUAL_MAILED,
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
    publishedWork: (id: string) => {
      const turnId = activeTurns.get(id) ?? null
      return turnId ? { activeTurn: { turnId } } : { activeTurn: null }
    },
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing, fencing, and legacy journal provenance read only these methods.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

describe('primary bot cross-bot follow-up policy and refusal codes', () => {
  const harness = createOrchestrationRpcHarness()
  const baseSessions = { ranger: [...sessionsOf.ranger!], docs: [...sessionsOf.docs!] }
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    // Ranger is designated as primary bot; Docs is a child bot with DOCS_CHAT as its Home Chat.
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    mail.bots[1]!.chatSessionId = DOCS_CHAT
    mail.bots.push(makeTestBot({ id: 'ops', name: 'Ops', chatSessionId: OPS_CHAT }))
    sessionsOf.ranger = [...baseSessions.ranger]
    sessionsOf.docs = [
      ...baseSessions.docs,
      DOCS_LEGACY_DELEGATED,
      DOCS_OTHER_BOT_CHAT,
      DOCS_AUTO_CHAT,
      DOCS_TEAMMATE_CHAT,
      DOCS_WORKER_CHAT,
      DOCS_MANUAL_MAILED
    ]
    sessionsOf.ops = [OPS_CHAT]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readRuntimePrimaryBotId reads only primaryBotId from UI state.
    const primaryUiState = { primaryBotId: 'ranger' } as ReturnType<typeof mail.runtime.getUIState>
    vi.spyOn(mail.runtime, 'getUIState').mockReturnValue(primaryUiState)
    seedSessionHost()
  })

  afterEach(() => {
    Object.assign(sessionsOf, baseSessions)
    delete sessionsOf.ops
    clearSessionCallerTokenRegistry()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('allows primary bot --chat new (question) and follow-ups (question & handoff) with bare, chat:, and session addresses', async () => {
    const initial = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Initial delegation',
      body: 'Audit module A'
    })
    expect(initial.message.to_handle).toBe(`orca_session_id:${DOCS_REQUEST}`)

    const storedInitial = mail.db.getBotRequest(initial.message.id)
    expect(storedInitial).toBeDefined()
    expect(JSON.parse(storedInitial!.record)).toMatchObject({
      fromBotId: 'ranger',
      toBotId: 'docs',
      createdChat: true
    })

    // Follow-up 1: bare chat UUID with --type question
    const followQuestion = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: DOCS_REQUEST,
      type: 'question',
      subject: 'Blind audit rework question',
      body: 'Please verify finding #1'
    })
    expect(followQuestion.message.to_handle).toBe(`orca_session_id:${DOCS_REQUEST}`)
    expect(followQuestion.message.type).toBe('question')
    expect(JSON.parse(mail.db.getBotRequest(followQuestion.message.id)!.record)).toMatchObject({
      createdChat: false
    })

    // Follow-up 2: chat:<id> prefix with --type handoff
    const followHandoff = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: `chat:${DOCS_REQUEST}`,
      type: 'handoff',
      subject: 'Mid-flight correction',
      body: 'Switch to plan B and pause edits'
    })
    expect(followHandoff.message.to_handle).toBe(`orca_session_id:${DOCS_REQUEST}`)
    expect(followHandoff.message.type).toBe('handoff')

    // Follow-up 3: direct orca_session_id:<id> with --type question
    const followSessionAddr = await mail.sent(RANGER_THREAD, {
      to: `orca_session_id:${DOCS_REQUEST}`,
      type: 'question',
      subject: 'Confirm status',
      body: 'Are tests green?'
    })
    expect(followSessionAddr.message.to_handle).toBe(`orca_session_id:${DOCS_REQUEST}`)
    expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledTimes(4)
  })

  it('allows follow-up into genuine pre-patch historical delegated chats when journal first prompt proves mail-notice origin', async () => {
    const legacyMsg = mail.db.insertMessage({
      id: 'msg_legacy_new_1',
      from: `orca_session_id:${RANGER_THREAD}`,
      to: `orca_session_id:${DOCS_LEGACY_DELEGATED}`,
      subject: 'Historical task',
      body: 'Run check',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-legacy-1', 'ranger', 'docs', 'question', 1, ?)`
      )
      .run(
        legacyMsg.id,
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
    journals[DOCS_LEGACY_DELEGATED] = [mailNoticeItem('prompt-legacy-1', 'msg_legacy_new_1')]

    const followUp = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: `chat:${DOCS_LEGACY_DELEGATED}`,
      type: 'handoff',
      subject: 'Follow-up after upgrade',
      body: 'Apply audit fix'
    })
    expect(followUp.message.to_handle).toBe(`orca_session_id:${DOCS_LEGACY_DELEGATED}`)
  })

  it('refuses primary bot sends to default Home Chat with primary_delegation_policy (not depth_cap_exceeded)', async () => {
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'question',
        subject: 'No chat flag',
        body: 'Should fail'
      }),
      'primary_delegation_policy'
    )
    expect(lastCardRefusal()).toBe('primary_delegation_policy')
  })

  it('refuses primary bot sends to explicit Home Chat, unrelated chats, other-bot chats, automation chats, worker-created chats, and non-new-chat history with chat_not_owned_by_delegator', async () => {
    // 1) Explicit Home Chat (even if an older bot_requests row targeted Home Chat!)
    const oldHomeMsg = mail.db.insertMessage({
      id: 'msg_old_home',
      from: `orca_session_id:${RANGER_THREAD}`,
      to: `orca_session_id:${DOCS_CHAT}`,
      subject: 'Old home ask',
      body: 'hi',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-home', 'ranger', 'docs', 'question', 1, ?)`
      )
      .run(
        oldHomeMsg.id,
        JSON.stringify({
          fromBotId: 'ranger',
          toBotId: 'docs',
          purpose: 'question',
          depth: 1,
          askers: [{ kind: 'owner' }]
        })
      )
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_CHAT,
        type: 'question',
        subject: 'Try Home Chat explicitly',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )
    expect(lastCardRefusal()).toBe('chat_not_owned_by_delegator')

    // 2) Unrelated manual chat on Docs (no bot_requests row)
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_THREAD,
        type: 'handoff',
        subject: 'Try independent chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )
    expect(lastCardRefusal()).toBe('chat_not_owned_by_delegator')

    // 3) Chat delegated by another bot (ops -> docs)
    const otherBotMsg = mail.db.insertMessage({
      id: 'msg_other_bot',
      from: `orca_session_id:${OPS_CHAT}`,
      to: `orca_session_id:${DOCS_OTHER_BOT_CHAT}`,
      subject: 'Ops ask',
      body: 'hi',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-ops', 'ops', 'docs', 'question', 1, ?)`
      )
      .run(
        otherBotMsg.id,
        JSON.stringify({
          fromBotId: 'ops',
          toBotId: 'docs',
          purpose: 'question',
          depth: 1,
          createdChat: true
        })
      )
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_OTHER_BOT_CHAT,
        type: 'question',
        subject: 'Try Ops delegated chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )
    expect(lastCardRefusal()).toBe('chat_not_owned_by_delegator')

    // 4) Automation-owned chat (even if bot_requests somehow pointed to it)
    mail.db.recordBotConversationActsFor(DOCS_AUTO_CHAT, {
      actsFor: [{ kind: 'owner' }],
      automationId: 'auto-1'
    })
    const autoMsg = mail.db.insertMessage({
      id: 'msg_auto_chat',
      from: `orca_session_id:${RANGER_THREAD}`,
      to: `orca_session_id:${DOCS_AUTO_CHAT}`,
      subject: 'Auto',
      body: 'hi',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-auto', 'ranger', 'docs', 'question', 1, ?)`
      )
      .run(
        autoMsg.id,
        JSON.stringify({
          fromBotId: 'ranger',
          toBotId: 'docs',
          purpose: 'question',
          depth: 1,
          createdChat: true
        })
      )
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_AUTO_CHAT,
        type: 'question',
        subject: 'Try automation chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )

    // 5) Chat whose earliest bot_request came from a worker (`fromWorker: true`)
    const workerReqMsg = mail.db.insertMessage({
      id: 'msg_worker_created',
      from: `orca_session_id:${WORKER}`,
      to: `orca_session_id:${DOCS_WORKER_CHAT}`,
      subject: 'Worker ask',
      body: 'hi',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-worker', 'ranger', 'docs', 'question', 1, ?)`
      )
      .run(
        workerReqMsg.id,
        JSON.stringify({
          fromBotId: 'ranger',
          toBotId: 'docs',
          fromWorker: true,
          purpose: 'question',
          depth: 1,
          createdChat: true
        })
      )
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_WORKER_CHAT,
        type: 'question',
        subject: 'Try worker-originated chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )

    // 6) Chat whose earliest bot_request had createdChat: false (sent into an already-existing chat)
    const existingMailed = mail.db.insertMessage({
      id: 'msg_existing_mailed',
      from: `orca_session_id:${RANGER_THREAD}`,
      to: `orca_session_id:${DOCS_MANUAL_MAILED}`,
      subject: 'Manual chat mail',
      body: 'hi',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-manual', 'ranger', 'docs', 'question', 1, ?)`
      )
      .run(
        existingMailed.id,
        JSON.stringify({
          fromBotId: 'ranger',
          toBotId: 'docs',
          purpose: 'question',
          depth: 1,
          createdChat: false
        })
      )
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_MANUAL_MAILED,
        type: 'question',
        subject: 'Try previously mailed manual chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )

    // 7) Chat belonging to another bot (`Ops`) named under `--to bot:Docs --chat <OPS_CHAT>`
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: OPS_CHAT,
        type: 'question',
        subject: 'Wrong bot chat',
        body: 'Must be refused'
      }),
      'bot_chat_not_found'
    )
  })

  it('preserves bot-share collaborator isolation on both target and sender chats', async () => {
    mail.bots[1]!.shares = [
      {
        kind: 'account',
        shareId: 'share-alice',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: 1,
        acceptedAt: 2
      }
    ]
    mail.db.recordBotConversationActsFor(DOCS_TEAMMATE_CHAT, {
      actsFor: [
        {
          kind: 'person',
          source: 'orca',
          userId: 'acct-alice',
          name: 'Alice',
          workspaceId: null,
          role: 'member'
        }
      ],
      listHolder: 'teammate:docs:acct-alice'
    })
    const mateMsg = mail.db.insertMessage({
      id: 'msg_teammate_chat',
      from: `orca_session_id:${RANGER_THREAD}`,
      to: `orca_session_id:${DOCS_TEAMMATE_CHAT}`,
      subject: 'Teammate chat',
      body: 'hi',
      type: 'question'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-mate', 'ranger', 'docs', 'question', 1, ?)`
      )
      .run(
        mateMsg.id,
        JSON.stringify({
          fromBotId: 'ranger',
          toBotId: 'docs',
          purpose: 'question',
          depth: 1,
          createdChat: true
        })
      )

    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_TEAMMATE_CHAT,
        type: 'question',
        subject: 'Try teammate chat',
        body: 'Must be refused'
      }),
      'chat_not_owned_by_delegator'
    )
    expect(lastCardRefusal()).toBe('chat_not_owned_by_delegator')
  })

  it('refuses primary bot invalid --type (--chat new with handoff) with invalid_delegation_type and preserves strict Depth-1 for non-primary bots and workers', async () => {
    // Primary bot --chat new with --type handoff -> invalid_delegation_type (not depth_cap_exceeded)
    await expectRpcErrorCode(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: 'new',
        type: 'handoff',
        subject: 'New handoff not allowed',
        body: 'Should fail'
      }),
      'invalid_delegation_type'
    )
    expect(lastCardRefusal()).toBe('invalid_delegation_type')

    // Non-primary child bot (Docs) delegating across bots -> depth_cap_exceeded
    await expectRpcErrorCode(
      mail.send(DOCS_THREAD, {
        to: 'bot:Ops',
        chat: 'new',
        type: 'question',
        subject: 'Child bot delegation',
        body: 'Must be refused'
      }),
      'depth_cap_exceeded'
    )
    expect(lastCardRefusal()).toBe('depth_cap_exceeded')

    // Non-primary child bot attempting follow-up into Ranger chat -> depth_cap_exceeded
    await expectRpcErrorCode(
      mail.send(DOCS_THREAD, {
        to: 'bot:Ranger',
        chat: RANGER_THREAD,
        type: 'question',
        subject: 'Child bot cross-bot follow-up',
        body: 'Must be refused'
      }),
      'depth_cap_exceeded'
    )
    expect(lastCardRefusal()).toBe('depth_cap_exceeded')

    // Worker dispatched by primary bot attempting cross-bot delegation -> depth_cap_exceeded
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
        to: 'bot:Docs',
        chat: 'new',
        type: 'question',
        subject: 'Worker cross-bot ask',
        body: 'Must be refused'
      }),
      'depth_cap_exceeded'
    )
  })

  it('queues follow-up safely into a working delegated chat without binding its lease to the earlier in-flight turn', async () => {
    await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Initial active task',
      body: 'Start work'
    })

    // Target chat is actively running turn-1 under process incarnation inc-docs-1.
    const issued = issueSessionCallerToken({
      orcaSessionId: DOCS_REQUEST,
      processIncarnation: 'inc-docs-1',
      botId: 'docs'
    })
    seedSessionHost(new Map([[DOCS_REQUEST, 'turn-1']]))

    const followUp = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: DOCS_REQUEST,
      type: 'handoff',
      delivery: 'queue',
      subject: 'Mid-flight correction',
      body: 'Adjust output format'
    })

    const lease = getWatchdogLease(mail.db, followUp.message.id)
    expect(lease).toMatchObject({
      askId: followUp.message.id,
      targetBot: 'docs',
      orcaSessionId: DOCS_REQUEST,
      boundProcessIncarnation: 'inc-docs-1',
      boundTurnId: null,
      state: 'active'
    })

    // Once turn-1 ends and turn-2 starts to handle the queued follow-up, caller fencing passes on turn-2.
    const verified = verifyCallerFencingAgainstLease(mail.db, {
      callerToken: issued.token,
      askId: followUp.message.id,
      requireCallerToken: true,
      hostOverride: {
        hasSession: () => true,
        publishedWork: () => ({ activeTurn: { turnId: 'turn-2' } })
      }
    })
    expect(verified.lease?.askId).toBe(followUp.message.id)

    // Process incarnation fencing remains strictly enforced (stale incarnation is still rejected).
    const staleProcessToken = issueSessionCallerToken({
      orcaSessionId: DOCS_REQUEST,
      processIncarnation: 'inc-docs-stale',
      botId: 'docs'
    })
    expect(() =>
      verifyCallerFencingAgainstLease(mail.db, {
        callerToken: staleProcessToken.token,
        askId: followUp.message.id,
        requireCallerToken: true,
        hostOverride: {
          hasSession: () => true,
          publishedWork: () => ({ activeTurn: { turnId: 'turn-2' } })
        }
      })
    ).toThrow(/Process incarnation mismatch/i)
  })
})
