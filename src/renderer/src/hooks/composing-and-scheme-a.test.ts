import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  classifyComposingSurface,
  createGlobalComposingTracker,
  setCurrentGlobalComposingStateForTests,
  TERMINAL_PTY_COMPOSING_WINDOW_MS
} from './useGlobalUserComposing'
import { resolveAgentAttention } from '../attention/agent-attention-policy'
import { deliverAgentAttentionNotification } from '../attention/agent-attention-notification-delivery'
import {
  filterChatlessSecurityApprovals,
  filterSessionSecurityApprovals,
  filterVisibleSessionSecurityApprovals,
  isPrimaryBotHomeChat,
  toSecurityApprovalStickyCandidate
} from '../components/native-chat/bot-items/decision-card/decision-card-slots'
import {
  buildSecurityApprovalDecisions,
  resolveSecurityApprovalChoice,
  securityApprovalCardSummary,
  submitSecurityApprovalDecision,
  subscribeSecurityApprovalsChanged,
  type SecurityApprovalCardItem
} from '../components/native-chat/bot-items/decision-card/security-approval-client'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async () => ({ status: 'approved' }))
}))

import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

function makeTarget(opts: {
  tagName: string
  type?: string
  isContentEditable?: boolean
  matches?: readonly string[]
}): EventTarget {
  const matched = new Set(opts.matches ?? [])
  const obj = {
    tagName: opts.tagName,
    ...(opts.type ? { type: opts.type } : {}),
    ...(opts.isContentEditable ? { isContentEditable: true } : {}),
    closest: (selector: string) =>
      selector
        .split(',')
        .map((s) => s.trim())
        .some((s) => matched.has(s))
        ? {}
        : null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal DOM EventTarget stub for surface classification tests.
  return obj as unknown as EventTarget
}

afterEach(() => {
  setCurrentGlobalComposingStateForTests({
    active: false,
    surfaces: [],
    lastKeystrokeAt: null,
    updatedAt: 0
  })
  vi.clearAllMocks()
})

describe('SRC-25: useGlobalUserComposing tracking across all 4 surfaces and focus-steal suppression', () => {
  it('classifies and tracks chat_input, document_editor (Monaco), terminal_pty (<4s), and browser_form', () => {
    const chatTextarea = makeTarget({ tagName: 'TEXTAREA' })
    const monacoNode = makeTarget({ tagName: 'TEXTAREA', matches: ['.monaco-editor'] })
    const terminalNode = makeTarget({ tagName: 'TEXTAREA', matches: ['.xterm'] })
    const browserFormNode = makeTarget({ tagName: 'INPUT', matches: ['[data-browser-form]'] })
    const buttonNode = makeTarget({ tagName: 'INPUT', type: 'button' })

    expect(classifyComposingSurface(chatTextarea)).toBe('chat_input')
    expect(classifyComposingSurface(monacoNode)).toBe('document_editor')
    expect(classifyComposingSurface(terminalNode)).toBe('terminal_pty')
    expect(classifyComposingSurface(browserFormNode)).toBe('browser_form')
    expect(classifyComposingSurface(buttonNode)).toBeNull()

    const reported: boolean[] = []
    const tracker = createGlobalComposingTracker({
      onStateChange: (s) => reported.push(s.active)
    })

    // 1. Chat input + IME composition
    const s1 = tracker.recordCompositionStart(chatTextarea, 1_000)
    expect(s1.active).toBe(true)
    expect(s1.surfaces).toEqual(['chat_input'])
    tracker.recordCompositionEnd(chatTextarea, 1_200)
    const s1Out = tracker.recordFocusOut(null, 1_300)
    expect(s1Out.active).toBe(false)

    // 2. Document / Monaco editor
    const s2 = tracker.recordFocusIn(monacoNode, 2_000)
    expect(s2.active).toBe(true)
    expect(s2.surfaces).toEqual(['document_editor'])
    tracker.recordFocusOut(null, 2_100)

    // 3. Terminal PTY (< 4s window)
    const s3 = tracker.recordKeystroke(terminalNode, 5_000)
    expect(s3.active).toBe(true)
    expect(s3.surfaces).toEqual(['terminal_pty'])
    expect(tracker.recompute(5_000 + TERMINAL_PTY_COMPOSING_WINDOW_MS - 1).active).toBe(true)
    expect(tracker.recompute(5_000 + TERMINAL_PTY_COMPOSING_WINDOW_MS).active).toBe(false)

    // 4. Built-in browser form
    const s4 = tracker.recordFocusIn(browserFormNode, 10_000)
    expect(s4.active).toBe(true)
    expect(s4.surfaces).toEqual(['browser_form'])
    expect(reported.length).toBeGreaterThanOrEqual(4)
  })

  it('suppresses popup/focus steal in agent-attention-policy and agent-attention-notification-delivery while composing', () => {
    setCurrentGlobalComposingStateForTests({
      active: true,
      surfaces: ['document_editor'],
      lastKeystrokeAt: 1000,
      updatedAt: 1000
    })

    const decision = resolveAgentAttention(
      {
        subject: { workspaceId: 'ws-1', surfaceKey: 'pane-1' },
        reason: 'agent-completion',
        settlesTurn: true,
        hasFreshActivityEvidence: true
      },
      {
        hasLiveSession: () => true,
        admitSurface: () => ({ admitted: true, groupId: 'g-1' }),
        isSurfaceViewed: () => false,
        isWorkspaceViewed: () => false,
        isWorkspaceActive: () => false,
        isWorkspaceMuted: () => false,
        resolveViewedSubjectKey: () => null
      }
    )
    expect(decision.admitted).toBe(true)
    if (decision.admitted) {
      expect(decision.unread).not.toBeNull()
      expect(decision.delivery.suppressPopupWhileComposing).toBe(true)
    }

    const dispatchSpy = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test global window stub.
    ;(globalThis as unknown as { window: unknown }).window = {
      api: { notifications: { dispatch: dispatchSpy } }
    }
    const results: unknown[] = []
    deliverAgentAttentionNotification(
      { source: 'agent-task-complete', worktreeId: 'ws-1' },
      { customSoundId: 'system', customSoundVolume: null },
      (res) => results.push(res)
    )
    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(results).toEqual([{ delivered: false, reason: 'suppressed-focus' }])
  })
})

describe('Scheme A UI reuse: decision-card-slots & security-approval-client', () => {
  it('routes chat-originated and chatless security approvals cleanly and submits strictly via harness.approvals.decide', async () => {
    const digest = 'a'.repeat(64)
    const approvals: SecurityApprovalCardItem[] = [
      {
        approvalId: 'apr_chat',
        approvalKind: 'm3_action_grant',
        targetRefId: 'ask-1',
        payloadDigest: digest,
        decisionCard: { summary: 'Resume 2FA session' },
        mirrorToExternalIm: 0,
        originSessionId: 'sess-home-1',
        originMessageId: null,
        status: 'pending',
        decidedByCallerKind: null,
        decidedAt: null,
        expiresAt: 9_999_999_999,
        createdAt: 100
      },
      {
        approvalId: 'apr_chatless',
        approvalKind: 'capability_bundle_apply',
        targetRefId: 'worker-1',
        payloadDigest: digest,
        decisionCard: { summary: 'Apply worker-1 bundle' },
        mirrorToExternalIm: 0,
        originSessionId: null,
        originMessageId: null,
        status: 'pending',
        decidedByCallerKind: null,
        decidedAt: null,
        expiresAt: 9_999_999_999,
        createdAt: 200
      }
    ]

    const inChat = filterSessionSecurityApprovals(approvals, 'sess-home-1')
    expect(inChat.map((a) => a.approvalId)).toEqual(['apr_chat'])
    const chatless = filterChatlessSecurityApprovals(approvals)
    expect(chatless.map((a) => a.approvalId)).toEqual(['apr_chatless'])

    const sticky = toSecurityApprovalStickyCandidate(inChat[0]!)
    expect(sticky).toEqual({
      itemUid: 'apr_chat',
      questionId: 'apr_chat',
      summary: 'Resume 2FA session',
      slotIndex: null,
      lastActivityAt: 100
    })

    const decisions = buildSecurityApprovalDecisions({
      question: 'Approve?',
      approveLabel: 'Approve',
      approveDetail: 'Yes',
      rejectLabel: 'Reject',
      rejectDetail: 'No'
    })
    expect(decisions[0]?.replies.map((r) => r.label)).toEqual(['Approve', 'Reject'])
    expect(resolveSecurityApprovalChoice('Approve', 'Approve')).toBe('approve')
    expect(resolveSecurityApprovalChoice('Reject', 'Approve')).toBe('reject')

    await submitSecurityApprovalDecision({
      approvalId: 'apr_chat',
      decision: 'approve',
      payloadDigest: digest,
      note: 'Verified'
    })
    expect(callRuntimeRpc).toHaveBeenCalledWith(expect.anything(), 'harness.approvals.decide', {
      approvalId: 'apr_chat',
      decision: 'approve',
      payloadDigest: digest,
      note: 'Verified'
    })
  })

  it('M-02 & n-01: surfaces chatless approvals on primary Home Chat, broadcasts decision sync to subscribers, and localizes fallback approvalKind headings', async () => {
    const digest = 'b'.repeat(64)
    const approvals: SecurityApprovalCardItem[] = [
      {
        approvalId: 'apr_session',
        approvalKind: 'm3_action_grant',
        targetRefId: 'ask-9',
        payloadDigest: digest,
        decisionCard: {},
        mirrorToExternalIm: 0,
        originSessionId: 'home-1',
        originMessageId: null,
        status: 'pending',
        decidedByCallerKind: null,
        decidedAt: null,
        expiresAt: 9_999_999_999,
        createdAt: 100
      },
      {
        approvalId: 'apr_cli_proposal',
        approvalKind: 'standing_program_activate',
        targetRefId: 'prog-1',
        payloadDigest: digest,
        decisionCard: {},
        mirrorToExternalIm: 0,
        originSessionId: null,
        originMessageId: null,
        status: 'pending',
        decidedByCallerKind: null,
        decidedAt: null,
        expiresAt: 9_999_999_999,
        createdAt: 200
      }
    ]

    expect(isPrimaryBotHomeChat({ id: 'chief', chatSessionId: 'home-1' }, 'home-1', 'chief')).toBe(
      true
    )
    expect(isPrimaryBotHomeChat({ id: 'chief', chatSessionId: 'home-1' }, 'side-2', 'chief')).toBe(
      false
    )
    expect(isPrimaryBotHomeChat({ id: 'worker', chatSessionId: 'home-w' }, 'home-w', 'chief')).toBe(
      false
    )

    // Primary Home Chat includes BOTH session-scoped AND chatless approvals
    const primaryVisible = filterVisibleSessionSecurityApprovals(approvals, 'home-1', true)
    expect(primaryVisible.map((a) => a.approvalId)).toEqual(['apr_session', 'apr_cli_proposal'])
    const nonPrimaryVisible = filterVisibleSessionSecurityApprovals(approvals, 'home-1', false)
    expect(nonPrimaryVisible.map((a) => a.approvalId)).toEqual(['apr_session'])

    // Shared renderer subscription store notifies listeners on submitSecurityApprovalDecision
    let syncNotifications = 0
    const unsubscribe = subscribeSecurityApprovalsChanged(() => {
      syncNotifications += 1
    })
    await submitSecurityApprovalDecision({
      approvalId: 'apr_cli_proposal',
      decision: 'approve',
      payloadDigest: digest
    })
    unsubscribe()
    expect(syncNotifications).toBe(1)

    // n-01: fallback headings NEVER expose raw snake_case approvalKind
    const localized = securityApprovalCardSummary(approvals[1]!, {
      standing_program_activate: '常駐專案啟用'
    })
    expect(localized).toBe('常駐專案啟用 · prog-1')
    const defaultFallback = securityApprovalCardSummary(approvals[0]!)
    expect(defaultFallback).toBe('High-impact action grant · ask-9')
    expect(defaultFallback).not.toContain('m3_action_grant')
  })
})
