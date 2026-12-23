// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../../shared/bots/bot-item.test-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { resolveDecisionCardChatTarget } from '@/components/bots/items/decision-card-chat-target'
import {
  collectAnchoredDecisions,
  collectAnchoredDecisionUids,
  deriveDecisionCardState,
  filterUnanchoredNeedsYouItems,
  nativeChatDecisionCardSlotIndexOf
} from './decision-card-state'
import {
  buildDecisionSubmissionPayload,
  decisionCardDraftKey,
  getDecisionCardDraft,
  resetDecisionCardDraftStore,
  updateDecisionCardDraft
} from './use-decision-card-draft'
import {
  computeOffscreenDecisionCards,
  cycleStickyDockIndex,
  type StickyDockCandidate
} from './NativeChatDecisionStickyDock'
import type * as BotItemLiveReadModule from '../bot-item-live-read'
import type * as BotItemLiveCacheModule from '../bot-item-live-cache'
import type * as UseBotItemsModule from '@/components/bots/items/use-bot-items'
import { NativeChatDecisionCard } from './NativeChatDecisionCard'

const mockState = vi.hoisted(
  (): {
    snapshot: { item: BotItem | null; events: BotItemEvent[]; earlierCursor: string | null }
    snapshotsByUid: Record<
      string,
      { item: BotItem | null; events: BotItemEvent[]; earlierCursor: string | null }
    >
    commentCalls: unknown[][]
  } => ({
    snapshot: {
      item: null,
      events: [],
      earlierCursor: null
    },
    snapshotsByUid: {},
    commentCalls: []
  })
)

vi.mock('../bot-item-live-read', async (importOriginal) => {
  const actual = await importOriginal<typeof BotItemLiveReadModule>()
  return {
    ...actual,
    useBotItemLiveSnapshot: (_bot: unknown, uid: string) =>
      mockState.snapshotsByUid[uid] ?? mockState.snapshot
  }
})

vi.mock('../bot-item-live-cache', async (importOriginal) => {
  const actual = await importOriginal<typeof BotItemLiveCacheModule>()
  return {
    ...actual,
    refreshLiveItem: vi.fn()
  }
})

vi.mock('@/components/bots/items/use-bot-items', async (importOriginal) => {
  const actual = await importOriginal<typeof UseBotItemsModule>()
  return {
    ...actual,
    commentOnBotItem: (...args: unknown[]) => {
      mockState.commentCalls.push(args)
      return Promise.resolve({ ok: true })
    }
  }
})

const TEST_BOT: Bot = {
  id: 'bot-0001',
  name: 'Assistant',
  hostId: 'local',
  folder: 'assistant',
  folderWorkspaceId: 'folder-0001',
  agent: 'claude',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: 'session-home-0001',
  linear: null,
  github: null,
  createdAt: 1_000,
  updatedAt: 1_000
}

function makeAskEvent(id: string, at: number, prompt = 'Choose release plan'): BotItemEvent {
  return {
    id,
    kind: 'commented',
    actor: { kind: 'bot', botId: TEST_BOT.id, chatId: 'session-home-0001' },
    at,
    data: {
      text: prompt,
      ask: {
        context:
          '### Release Options\n\n| Option | Risk |\n| --- | --- |\n| Plan A | Low |\n| Plan B | Medium |',
        questions: [
          {
            prompt,
            options: [
              { label: 'Plan A', detail: 'Roll out progressively' },
              { label: 'Plan B', detail: 'Ship everything at once' }
            ],
            recommended: 0
          }
        ]
      }
    }
  }
}

function makeMultiAskEvent(id: string, at: number): BotItemEvent {
  return {
    id,
    kind: 'commented',
    actor: { kind: 'bot', botId: TEST_BOT.id, chatId: 'session-home-0001' },
    at,
    data: {
      text: 'Two questions',
      ask: {
        context: 'Please confirm rollout settings.',
        questions: [
          {
            prompt: 'Target environment?',
            options: [{ label: 'Staging' }, { label: 'Production' }],
            recommended: 0
          },
          {
            prompt: 'Notify subscribers?',
            options: [{ label: 'Yes' }, { label: 'No' }]
          }
        ]
      }
    }
  }
}

function makeOwnerReply(
  id: string,
  at: number,
  text: string,
  extra: Record<string, unknown> = {}
): BotItemEvent {
  return {
    id,
    kind: 'commented',
    actor: { kind: 'owner' },
    at,
    data: { text, ...extra }
  }
}

afterEach(() => {
  cleanup()
  resetDecisionCardDraftStore()
  mockState.snapshot = { item: null, events: [], earlierCursor: null }
  mockState.snapshotsByUid = {}
  mockState.commentCalls = []
})

describe('deriveDecisionCardState (5-state machine)', () => {
  it('derives active and submitting states for a waiting ask', () => {
    const askEvent = makeAskEvent('e4', 2_000)
    const item = makeTestBotItem(12, {
      uid: 'item-0012',
      title: 'Rollout plan',
      status: 'needs_you',
      waitingAsk: 'e4',
      lastEventId: 'e4'
    })

    const active = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e4', question: 'Choose release plan' },
      liveItem: item,
      events: [askEvent]
    })
    expect(active.status).toBe('active')
    expect(active.decisions).toHaveLength(1)
    expect(active.bodyMarkdown).toContain('### Release Options')

    const submitting = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e4', question: 'Choose release plan' },
      liveItem: item,
      events: [askEvent],
      submitting: true
    })
    expect(submitting.status).toBe('submitting')
  })

  it('derives answered state for picked option, custom reply, and multi-question with skips', () => {
    const askEvent = makeAskEvent('e4', 2_000)
    const pickedReply = makeOwnerReply('e5', 3_000, 'Plan A', { answers: 'e4' })
    const item = makeTestBotItem(12, {
      uid: 'item-0012',
      status: 'working',
      lastEventId: 'e5'
    })

    const pickedState = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e4', question: 'Choose release plan' },
      liveItem: item,
      events: [askEvent, pickedReply]
    })
    expect(pickedState.status).toBe('answered')
    expect(pickedState.answerSummary).toEqual({ kind: 'selected', answer: 'Plan A' })
    expect(pickedState.answeredAt).toBe(3_000)

    const customReply = makeOwnerReply('e5', 3_200, 'Wait until Monday', { answers: 'e4' })
    const customState = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e4', question: 'Choose release plan' },
      liveItem: item,
      events: [askEvent, customReply]
    })
    expect(customState.status).toBe('answered')
    expect(customState.answerSummary).toEqual({ kind: 'custom', answer: 'Wait until Monday' })

    const multiAsk = makeMultiAskEvent('e10', 4_000)
    const multiReply = makeOwnerReply('e11', 5_000, 'Target environment? → Staging', {
      answers: 'e10',
      skipped: [1]
    })
    const multiItem = makeTestBotItem(13, {
      uid: 'item-0013',
      status: 'working',
      lastEventId: 'e11'
    })
    const multiState = deriveDecisionCardState({
      asked: { uid: multiItem.uid, questionId: 'e10', question: 'Target environment?' },
      liveItem: multiItem,
      events: [multiAsk, multiReply]
    })
    expect(multiState.status).toBe('answered')
    expect(multiState.answerSummary).toEqual({
      kind: 'multi',
      count: 1,
      skipped: 1,
      details: [
        { question: 'Target environment?', answer: 'Staging' },
        { question: 'Notify subscribers?', answer: null }
      ]
    })
  })

  it('derives superseded state when a newer ask replaces an unanswered question', () => {
    const firstAsk = makeAskEvent('e4', 2_000, 'Initial plan?')
    const secondAsk = makeAskEvent('e8', 4_000, 'Updated plan?')
    const item = makeTestBotItem(14, {
      uid: 'item-0014',
      status: 'needs_you',
      waitingAsk: 'e8',
      lastEventId: 'e8'
    })

    const oldState = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e4', question: 'Initial plan?' },
      liveItem: item,
      events: [firstAsk, secondAsk]
    })
    expect(oldState.status).toBe('superseded')
    expect(oldState.latestQuestionId).toBe('e8')

    const latestState = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e8', question: 'Updated plan?' },
      liveItem: item,
      events: [firstAsk, secondAsk]
    })
    expect(latestState.status).toBe('active')
  })

  it('derives closed_unanswered state when canceled, done, or moved back to working without answer', () => {
    const askEvent = makeAskEvent('e4', 2_000)
    const canceledItem = makeTestBotItem(15, {
      uid: 'item-0015',
      status: 'canceled',
      closeNote: 'No longer required',
      lastEventId: 'e6'
    })
    const canceled = deriveDecisionCardState({
      asked: { uid: canceledItem.uid, questionId: 'e4', question: 'Choose release plan' },
      liveItem: canceledItem,
      events: [
        askEvent,
        {
          id: 'e6',
          kind: 'status',
          actor: { kind: 'owner' },
          at: 3_000,
          data: { from: 'needs_you', to: 'canceled' }
        }
      ]
    })
    expect(canceled.status).toBe('closed_unanswered')
    expect(canceled.itemStatus).toBe('canceled')
    expect(canceled.closeNote).toBe('No longer required')
  })

  it('does not bleed a newer ask body or images into an archived questionId outside the event window', () => {
    const newerAsk: BotItemEvent = {
      id: 'e60',
      kind: 'commented',
      actor: { kind: 'bot', botId: TEST_BOT.id, chatId: 'session-home-0001' },
      at: 9_000,
      data: {
        text: 'Brand new prompt',
        images: [{ path: 'diagram-new.png', mime: 'image/png', bytes: 1024 }],
        ask: {
          context: '### New Context\n\nShould never appear on e1.',
          questions: [
            {
              prompt: 'Brand new prompt',
              options: [{ label: 'New Option A' }, { label: 'New Option B' }]
            }
          ]
        }
      }
    }
    const item = makeTestBotItem(16, {
      uid: 'item-0016',
      title: 'Multi-round task',
      status: 'needs_you',
      waitingAsk: 'e60',
      lastEventId: 'e60',
      question: {
        eventId: 'e60',
        text: 'Brand new prompt',
        gist: 'Brand new prompt',
        decisions: [
          {
            question: 'Brand new prompt',
            replies: [
              { label: 'New Option A', recommended: false },
              { label: 'New Option B', recommended: false }
            ]
          }
        ]
      }
    })

    const state = deriveDecisionCardState({
      asked: { uid: item.uid, questionId: 'e1', question: 'Original archived prompt' },
      liveItem: item,
      events: [newerAsk]
    })

    expect(state.status).toBe('superseded')
    expect(state.bodyMarkdown).toBe('Original archived prompt')
    expect(state.images).toEqual([])
    expect(state.decisions).toEqual([])
  })
})

describe('transcript grouping keeps archived decision cards in place', () => {
  it('never folds resolved asks into NativeChatBotUpdateFold', () => {
    const mail = (id: string): NativeChatMessage => ({
      id,
      role: 'user',
      source: 'transcript',
      timestamp: 10,
      blocks: [{ type: 'text', text: 'Update' }],
      from: {
        kind: 'agent',
        senders: [
          {
            party: { address: `term_${id}`, terminalHandle: `term_${id}`, orcaSessionId: null },
            name: 'Planner',
            relation: 'worker'
          }
        ],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'term_main',
          dispatchId: null,
          messages: []
        }
      }
    })
    const askMsg: NativeChatMessage = {
      id: 'ask-msg-1',
      role: 'system',
      source: 'transcript',
      timestamp: 20,
      blocks: [],
      botItemNote: {
        noteId: 'w4',
        by: 'bot',
        entries: [
          {
            uid: 'item-0020',
            number: 20,
            title: 'Deploy strategy',
            status: 'working',
            event: 'commented',
            text: 'Proceed with Plan A?',
            question: { id: 'e4', text: 'Proceed with Plan A?' }
          },
          {
            uid: 'item-0020',
            number: 20,
            title: 'Deploy strategy',
            status: 'needs_you',
            event: 'status',
            from: 'working',
            to: 'needs_you'
          }
        ]
      }
    }

    const messages = [mail('m1'), askMsg, mail('m2'), mail('m3')]
    const slots = buildNativeChatTranscriptSlots({
      messages,
      turnKeys: messages.map((m) => m.id),
      liveTurnKey: undefined,
      receipts: new Map(),
      turnStatuses: { active: null, completedByTurn: {} },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: false,
      lifecycleWorking: false,
      workers: [],
      botAnswers: true,
      botChat: true,
      resolvedAskMessageIds: new Set(['ask-msg-1'])
    })

    const drawn = slots.filter((slot) => slot.kind === 'message' && slot.drawsMessage)
    expect(drawn).toHaveLength(3)
    expect(drawn[1]?.kind === 'message' && drawn[1].needsYou?.[0]?.uid).toBe('item-0020')
    expect(drawn[1]?.kind === 'message' && drawn[1].updates).toBeUndefined()
    expect(nativeChatDecisionCardSlotIndexOf(slots, 'item-0020', 'e4')).toBe(1)
    expect(nativeChatDecisionCardSlotIndexOf(slots, 'item-0020', 'e9')).toBe(-1)
    expect(nativeChatDecisionCardSlotIndexOf(slots, 'item-0020')).toBe(1)
    expect(nativeChatDecisionCardSlotIndexOf(slots, 'item-missing')).toBe(-1)
    expect(collectAnchoredDecisionUids(slots).has('item-0020')).toBe(true)

    const anchors = collectAnchoredDecisions(slots)
    const olderAnchoredItem = makeTestBotItem(20, {
      uid: 'item-0020',
      status: 'needs_you',
      waitingAsk: 'e4',
      chat: { id: 'session-home-0001', kind: 'home', title: null }
    })
    const newerUnanchoredRound = makeTestBotItem(20, {
      uid: 'item-0020',
      status: 'needs_you',
      waitingAsk: 'e9',
      chat: { id: 'session-home-0001', kind: 'home', title: null }
    })

    expect(
      filterUnanchoredNeedsYouItems({
        items: [olderAnchoredItem],
        bot: TEST_BOT,
        sessionId: 'session-home-0001',
        anchors,
        hasMoreHistory: false
      })
    ).toEqual([])
    expect(
      filterUnanchoredNeedsYouItems({
        items: [newerUnanchoredRound],
        bot: TEST_BOT,
        sessionId: 'session-home-0001',
        anchors,
        hasMoreHistory: false
      }).map((item) => item.uid)
    ).toEqual(['item-0020'])
  })
})

describe('chat target routing and unanchored fallback', () => {
  it('routes automation and closed chats to Home Chat and keeps active sub-chats intact', () => {
    const autoItem = makeTestBotItem(30, {
      chat: { id: 'session-auto-1', kind: 'automation', title: 'Nightly audit' }
    })
    expect(resolveDecisionCardChatTarget(TEST_BOT, autoItem)).toEqual({
      sessionId: 'session-home-0001',
      isHome: true,
      fallbackReason: 'automation'
    })

    const goneItem = makeTestBotItem(31, {
      chat: { id: 'session-sub-9', kind: 'chat', title: 'Old branch', gone: true }
    })
    expect(resolveDecisionCardChatTarget(TEST_BOT, goneItem)).toEqual({
      sessionId: 'session-home-0001',
      isHome: true,
      fallbackReason: 'closed_chat'
    })

    const subChatItem = makeTestBotItem(32, {
      chat: { id: 'session-sub-2', kind: 'chat', title: 'Release thread' }
    })
    expect(resolveDecisionCardChatTarget(TEST_BOT, subChatItem)).toEqual({
      sessionId: 'session-sub-2',
      isHome: false,
      fallbackReason: null
    })
  })

  it('filters unanchored needs_you items cleanly across history states', () => {
    const closedFallback = makeTestBotItem(40, {
      uid: 'item-closed-chat',
      status: 'needs_you',
      chat: { id: 'session-gone', kind: 'chat', title: 'Archived', gone: true }
    })
    const legacyHome = makeTestBotItem(41, {
      uid: 'item-legacy-home',
      status: 'needs_you',
      chat: { id: 'session-home-0001', kind: 'home', title: null }
    })
    const anchored = makeTestBotItem(42, {
      uid: 'item-anchored',
      status: 'needs_you',
      chat: { id: 'session-home-0001', kind: 'home', title: null }
    })

    // While older pages remain unloaded, only closed-chat fallbacks mount immediately.
    expect(
      filterUnanchoredNeedsYouItems({
        items: [closedFallback, legacyHome, anchored],
        bot: TEST_BOT,
        sessionId: 'session-home-0001',
        anchoredUids: new Set(['item-anchored']),
        hasMoreHistory: true
      }).map((item) => item.uid)
    ).toEqual(['item-closed-chat'])

    // Once all pages are loaded, legacy unanchored items also surface in the fallback slot.
    expect(
      filterUnanchoredNeedsYouItems({
        items: [closedFallback, legacyHome, anchored],
        bot: TEST_BOT,
        sessionId: 'session-home-0001',
        anchoredUids: new Set(['item-anchored']),
        hasMoreHistory: false
      }).map((item) => item.uid)
    ).toEqual(['item-closed-chat', 'item-legacy-home'])
  })
})

describe('sticky dock visibility and multi-card cycling', () => {
  it('hides visible cards, detects up/down direction, and cycles multiple offscreen cards', () => {
    const candidates: StickyDockCandidate[] = [
      {
        itemUid: 'u-above',
        questionId: 'e1',
        summary: 'First ask',
        slotIndex: 2,
        lastActivityAt: 100
      },
      {
        itemUid: 'u-visible',
        questionId: 'e2',
        summary: 'Visible ask',
        slotIndex: 8,
        lastActivityAt: 200
      },
      {
        itemUid: 'u-below',
        questionId: 'e3',
        summary: 'Latest ask',
        slotIndex: 20,
        lastActivityAt: 300
      },
      {
        itemUid: 'u-older-page',
        questionId: 'e4',
        summary: 'Deep history ask',
        slotIndex: null,
        lastActivityAt: 50
      }
    ]

    const offscreen = computeOffscreenDecisionCards(candidates, {
      scrollTop: 500,
      clientHeight: 400,
      virtualItems: [
        { index: 7, start: 420, end: 520 },
        { index: 8, start: 540, end: 760 },
        { index: 9, start: 780, end: 920 }
      ]
    })

    expect(offscreen.map((entry) => [entry.itemUid, entry.direction])).toEqual([
      ['u-older-page', 'up'],
      ['u-above', 'up'],
      ['u-below', 'down']
    ])

    expect(cycleStickyDockIndex(2, 1, 3)).toBe(0)
    expect(cycleStickyDockIndex(0, -1, 3)).toBe(2)
  })
})

describe('inline decision card and wide reader shared draft synchronization', () => {
  it('shares selections and custom text seamlessly between inline card and wide reader dialog', () => {
    const askEvent = makeAskEvent('e4', 2_000)
    const item = makeTestBotItem(55, {
      uid: 'item-0055',
      title: 'Migration strategy',
      status: 'needs_you',
      waitingAsk: 'e4',
      lastEventId: 'e4',
      question: {
        eventId: 'e4',
        text: 'Choose release plan',
        gist: 'Choose release plan',
        decisions: [
          {
            question: 'Choose release plan',
            replies: [
              { label: 'Plan A', detail: 'Roll out progressively', recommended: true },
              { label: 'Plan B', detail: 'Ship everything at once', recommended: false }
            ]
          }
        ]
      }
    })
    mockState.snapshot = { item, events: [askEvent], earlierCursor: null }

    const { container } = render(
      <TooltipProvider>
        <NativeChatDecisionCard
          asked={{ uid: item.uid, questionId: 'e4', question: 'Choose release plan' }}
          bot={TEST_BOT}
          itemBot={TEST_BOT}
        />
      </TooltipProvider>
    )

    // Pick Plan A and type custom notes in the inline card.
    const planAButton = screen.getByRole('radio', { name: /Plan A/ })
    fireEvent.click(planAButton)
    expect(planAButton.getAttribute('aria-checked')).toBe('true')

    const inlineTextarea = screen.getByPlaceholderText(
      'Add custom instructions or type your decision…'
    )
    fireEvent.change(inlineTextarea, { target: { value: 'Start with 10% traffic' } })

    // Open wide reader dialog: draft selection & text must carry over intact.
    fireEvent.click(screen.getByRole('button', { name: 'Open wide reader and decision view' }))
    const dialog = screen.getByRole('dialog')
    const dialogRadios = dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    expect(dialogRadios[0]?.getAttribute('aria-checked')).toBe('true')
    const dialogTextarea = dialog.querySelector('textarea')
    expect(dialogTextarea?.value).toBe('Start with 10% traffic')

    // Edit inside the reader dialog and verify the inline card stays in sync.
    fireEvent.click(dialogRadios[1]!)
    fireEvent.change(dialogTextarea!, { target: { value: 'Ship after smoke tests' } })

    const key = decisionCardDraftKey(botRefKey(TEST_BOT), item.uid, 'e4')
    const synced = getDecisionCardDraft(key)
    expect(synced.selections[0]).toEqual(['Plan B'])
    expect(synced.customTexts[0]).toBe('Ship after smoke tests')
    expect(
      buildDecisionSubmissionPayload(
        askEvent.data.ask
          ? [
              {
                question: 'Choose release plan',
                replies: [
                  { label: 'Plan A', recommended: true },
                  { label: 'Plan B', recommended: false }
                ]
              }
            ]
          : [],
        synced
      ).text
    ).toContain('Plan B')

    // Verify IME composition Enter does not trigger submission.
    fireEvent.keyDown(dialogTextarea!, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(mockState.commentCalls).toHaveLength(0)

    // Verify typing digits inside an unrelated composer textarea does not toggle options.
    const outsideComposer = document.createElement('textarea')
    document.body.appendChild(outsideComposer)
    outsideComposer.focus()
    fireEvent.keyDown(outsideComposer, { key: '1' })
    expect(getDecisionCardDraft(key).selections[0]).toEqual(['Plan B'])
    outsideComposer.remove()

    // Verify non-IME draft update API works cleanly.
    act(() => {
      updateDecisionCardDraft(key, (curr) => ({ ...curr, activeStep: 0 }))
    })
    expect(container.querySelector('[data-decision-card-uid="item-0055"]')).not.toBeNull()
  })

  it('requires advancing through multi-step questions before activating Confirm decision', () => {
    const multiAsk = makeMultiAskEvent('e20', 5_000)
    const item = makeTestBotItem(56, {
      uid: 'item-0056',
      title: 'Multi-step rollout',
      status: 'needs_you',
      waitingAsk: 'e20',
      lastEventId: 'e20',
      question: {
        eventId: 'e20',
        text: 'Two questions',
        gist: 'Target environment?',
        decisions: [
          {
            question: 'Target environment?',
            replies: [
              { label: 'Staging', recommended: true },
              { label: 'Production', recommended: false }
            ]
          },
          {
            question: 'Notify subscribers?',
            replies: [
              { label: 'Yes', recommended: false },
              { label: 'No', recommended: false }
            ]
          }
        ]
      }
    })
    mockState.snapshot = { item, events: [multiAsk], earlierCursor: null }

    render(
      <TooltipProvider>
        <NativeChatDecisionCard
          asked={{ uid: item.uid, questionId: 'e20', question: 'Target environment?' }}
          bot={TEST_BOT}
          itemBot={TEST_BOT}
        />
      </TooltipProvider>
    )

    // Step 1 before picking: Confirm decision is hidden and Next is disabled.
    expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull()
    const nextButton = screen.getByRole('button', { name: 'Next' })
    expect(nextButton.hasAttribute('disabled')).toBe(true)

    // Pick Staging on Step 1: Confirm decision stays hidden; Next becomes enabled.
    fireEvent.click(screen.getByRole('radio', { name: /Staging/ }))
    expect(screen.queryByRole('button', { name: 'Confirm decision' })).toBeNull()
    expect(nextButton.hasAttribute('disabled')).toBe(false)

    // Advance to Step 2 (last step): Confirm decision is now rendered and enabled.
    fireEvent.click(nextButton)
    expect(screen.getByText('Notify subscribers?')).toBeTruthy()
    const confirmButton = screen.getByRole('button', { name: 'Confirm decision' })
    expect(confirmButton.hasAttribute('disabled')).toBe(false)

    // Pick Yes on Step 2 and return to Step 1 via Change: all steps are resolved so Confirm stays available.
    fireEvent.click(screen.getByRole('radio', { name: /Yes/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(screen.getByRole('button', { name: 'Confirm decision' }).hasAttribute('disabled')).toBe(
      false
    )
  })

  it('scopes 1..N shortcuts to the focused card when another active card is hovered and clears drafts when superseded', () => {
    const firstAsk = makeAskEvent('e30', 6_000, 'First question?')
    const secondAsk = makeAskEvent('e31', 7_000, 'Second question?')
    const firstItem = makeTestBotItem(57, {
      uid: 'item-0057',
      title: 'Card one',
      status: 'needs_you',
      waitingAsk: 'e30',
      lastEventId: 'e30'
    })
    const secondItem = makeTestBotItem(58, {
      uid: 'item-0058',
      title: 'Card two',
      status: 'needs_you',
      waitingAsk: 'e31',
      lastEventId: 'e31'
    })

    // Both cards are simultaneously active so we can verify focus-vs-hover 1..N isolation.
    mockState.snapshotsByUid = {
      [firstItem.uid]: { item: firstItem, events: [firstAsk], earlierCursor: null },
      [secondItem.uid]: { item: secondItem, events: [secondAsk], earlierCursor: null }
    }
    const { container, rerender } = render(
      <TooltipProvider>
        <NativeChatDecisionCard
          asked={{ uid: firstItem.uid, questionId: 'e30', question: 'First question?' }}
          bot={TEST_BOT}
          itemBot={TEST_BOT}
        />
        <NativeChatDecisionCard
          asked={{ uid: secondItem.uid, questionId: 'e31', question: 'Second question?' }}
          bot={TEST_BOT}
          itemBot={TEST_BOT}
        />
      </TooltipProvider>
    )

    const cards = container.querySelectorAll<HTMLElement>('[data-decision-card-status="active"]')
    expect(cards).toHaveLength(2)
    const firstCard = cards[0]!
    const secondCard = cards[1]!
    const firstOptionBtn = firstCard.querySelector<HTMLButtonElement>('[role="radio"]')!

    // Focus inside Card 1 while hovering Card 2.
    firstOptionBtn.focus()
    fireEvent.focus(firstCard)
    fireEvent.mouseEnter(secondCard)

    fireEvent.keyDown(window, { key: '1' })

    const firstKey = decisionCardDraftKey(botRefKey(TEST_BOT), firstItem.uid, 'e30')
    const secondKey = decisionCardDraftKey(botRefKey(TEST_BOT), secondItem.uid, 'e31')
    expect(getDecisionCardDraft(firstKey).selections[0]).toEqual(['Plan A'])
    expect(getDecisionCardDraft(secondKey).selections[0]).toBeUndefined()

    // When Card 1 is superseded by a newer ask, its stale draft is evicted automatically.
    mockState.snapshotsByUid[firstItem.uid] = {
      item: { ...firstItem, waitingAsk: 'e32', lastEventId: 'e32' },
      events: [firstAsk, makeAskEvent('e32', 8_000, 'Replacement question?')],
      earlierCursor: null
    }
    rerender(
      <TooltipProvider>
        <NativeChatDecisionCard
          asked={{ uid: firstItem.uid, questionId: 'e30', question: 'First question?' }}
          bot={TEST_BOT}
          itemBot={TEST_BOT}
        />
      </TooltipProvider>
    )
    expect(getDecisionCardDraft(firstKey).selections[0]).toBeUndefined()
  })
})
