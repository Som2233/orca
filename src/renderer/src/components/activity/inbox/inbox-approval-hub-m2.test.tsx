// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { NativeChatUnanchoredDecisionCards } from '@/components/native-chat/bot-items/decision-card/NativeChatUnanchoredDecisionCards'
import { NativeChatOutboxCards } from '@/components/native-chat/bot-items/decision-card/NativeChatOutboxCards'
import type { SecurityApprovalCardItem } from '@/components/native-chat/bot-items/decision-card/security-approval-client'
import { ActivityInboxCategoryPills } from './ActivityInboxCategoryPills'
import {
  BackgroundRecordInboxRow,
  OutboxIntentInboxRow,
  SecurityApprovalInboxRow
} from './ActivityInboxHarnessRows'
import {
  EMPTY_HARNESS_INBOX_SNAPSHOT,
  setHarnessInboxSnapshotForTests,
  useHarnessInboxAttentionPolling
} from './harness-inbox-client'

const rpcMock = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcMock(...args)
}))

vi.mock('@/components/activity/inbox/use-bot-needs-you-items', () => ({
  useBotNeedsYouItems: () => ({ read: { items: [] } })
}))

const primaryBot: Bot = {
  id: 'bot-primary-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Main Assistant',
  folderWorkspaceId: 'folder-primary',
  chatSessionId: 'sess-primary-home',
  agent: 'claude',
  paused: false
} as Bot

const chatApproval: SecurityApprovalCardItem = {
  approvalId: 'apr_chat_1',
  approvalKind: 'm3_action_grant',
  targetRefId: 'act_1',
  payloadDigest: 'b'.repeat(64),
  decisionCard: { title: '确认发布最新变更' },
  mirrorToExternalIm: 0,
  originSessionId: 'sess-primary-home',
  originMessageId: 'msg-1',
  status: 'pending',
  decidedByCallerKind: null,
  decidedAt: null,
  expiresAt: Date.now() + 60_000,
  createdAt: Date.now()
}

const chatlessProposal: SecurityApprovalCardItem = {
  approvalId: 'apr_chatless_1',
  approvalKind: 'skill_script_promotion',
  targetRefId: 'skill_1',
  payloadDigest: 'c'.repeat(64),
  decisionCard: {
    title: '收录新的周报整理技能',
    skillName: '周报整理'
  },
  mirrorToExternalIm: 0,
  originSessionId: null,
  originMessageId: null,
  status: 'pending',
  decidedByCallerKind: null,
  decidedAt: null,
  expiresAt: Date.now() + 60_000,
  createdAt: Date.now()
}

describe('Module 2 Unified Inbox & Approval Hub', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    rpcMock.mockReset()
    rpcMock.mockResolvedValue({ approvals: [] })
    setHarnessInboxSnapshotForTests(EMPTY_HARNESS_INBOX_SNAPSHOT)
  })

  it('removes QuietSupervisorPanel from AppWorkspaceShell', () => {
    const shellPath = resolve(process.cwd(), 'src/renderer/src/app-shell/AppWorkspaceShell.tsx')
    const source = readFileSync(shellPath, 'utf8')
    expect(source).not.toContain('QuietSupervisorPanel')
  })

  it('never injects chatless system proposals into the main conversation while rendering session-originated approvals', async () => {
    rpcMock.mockImplementation(async (_target, method) => {
      if (method === 'harness.approvals.list') {
        return { approvals: [chatApproval, chatlessProposal] }
      }
      return EMPTY_HARNESS_INBOX_SNAPSHOT
    })

    render(
      <NativeChatUnanchoredDecisionCards
        bot={primaryBot}
        sessionId="sess-primary-home"
        slots={[]}
        hasMoreHistory={false}
      />
    )

    await waitFor(() => {
      expect(document.querySelector('[data-security-approval-id="apr_chat_1"]')).not.toBeNull()
    })
    // Chatless background proposal must NEVER appear in the chat transcript!
    expect(document.querySelector('[data-security-approval-id="apr_chatless_1"]')).toBeNull()
  })

  it('renders inline outbound confirm and security interception cards and folds settled state on action', async () => {
    rpcMock.mockResolvedValue({
      intentId: 'out_1',
      action: 'approve_send',
      gateStatus: 'delivered'
    })
    render(
      <NativeChatOutboxCards
        items={[
          {
            intentId: 'out_1',
            kind: 'outbound_confirm',
            proposerSessionId: 'sess-primary-home',
            targetChannelAnchor: 'slack:#team',
            severity: 'L2',
            previewBody: '本周状态同步已完成',
            privacyPassed: true,
            canRedactAndResubmit: false,
            interceptionReason: null,
            gateStatus: 'pending_confirm',
            createdAt: Date.now(),
            deliveredAt: null
          },
          {
            intentId: 'out_2',
            kind: 'security_interception',
            proposerSessionId: 'sess-primary-home',
            targetChannelAnchor: 'slack:#team',
            severity: 'L2',
            previewBody: 'Header text\n[line left out: it looked like it held a secret]',
            privacyPassed: false,
            canRedactAndResubmit: true,
            interceptionReason: 'secret_detected',
            gateStatus: 'rejected_policy',
            createdAt: Date.now(),
            deliveredAt: null
          }
        ]}
      />
    )

    expect(screen.getByText('本周状态同步已完成')).toBeInTheDocument()
    const confirmBtn = document.querySelector(
      '[data-outbox-confirm-send="out_1"]'
    ) as HTMLButtonElement
    fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith({ kind: 'local' }, 'harness.outbox.resolve', {
        intentId: 'out_1',
        action: 'approve_send'
      })
      expect(document.querySelector('[data-outbox-card-settled="sent"]')).not.toBeNull()
    })
  })

  it('switches Inbox category pills (all / waiting / background) cleanly', () => {
    const onChange = vi.fn()
    render(
      <ActivityInboxCategoryPills
        value="all"
        onChange={onChange}
        waitingCount={3}
        backgroundCount={5}
      />
    )
    fireEvent.click(
      document.querySelector('[data-inbox-category-pill="waiting"]') as HTMLButtonElement
    )
    expect(onChange).toHaveBeenCalledWith('waiting')
    fireEvent.click(
      document.querySelector('[data-inbox-category-pill="background"]') as HTMLButtonElement
    )
    expect(onChange).toHaveBeenCalledWith('background')
  })

  it('renders chatless proposal in Inbox with plain-language diff and approves in-place via harness.approvals.decide', async () => {
    rpcMock.mockResolvedValue({ status: 'approved' })
    render(
      <SecurityApprovalInboxRow
        rowKey="security_approval:apr_chatless_1"
        approval={chatlessProposal}
        selected={false}
        onOpened={vi.fn()}
      />
    )
    const rowBtn = document.querySelector('[data-activity-inbox-row-button]') as HTMLButtonElement
    fireEvent.click(rowBtn)

    const approveBtn = await waitFor(() => {
      const btn = document.querySelector('[data-inbox-chatless-approve="apr_chatless_1"]')
      expect(btn).not.toBeNull()
      return btn as HTMLButtonElement
    })
    fireEvent.click(approveBtn)

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith(
        { kind: 'local' },
        'harness.approvals.decide',
        expect.objectContaining({
          approvalId: 'apr_chatless_1',
          decision: 'approve',
          payloadDigest: 'c'.repeat(64)
        })
      )
    })
  })

  it('renders outbox dual-card row and silent background completion row in Inbox', () => {
    const { rerender } = render(
      <OutboxIntentInboxRow
        rowKey="outbox_intent:out_1"
        item={{
          intentId: 'out_1',
          kind: 'security_interception',
          proposerSessionId: 'sess-primary-home',
          targetChannelAnchor: 'slack:#ops',
          severity: 'L2',
          previewBody: '[redacted: secret policy violation]',
          privacyPassed: false,
          interceptionReason: 'secret_detected',
          gateStatus: 'rejected_policy',
          createdAt: Date.now(),
          deliveredAt: null
        }}
        selected={false}
        onOpened={vi.fn()}
      />
    )
    expect(document.querySelector('[data-inbox-harness-row="out_1"]')).not.toBeNull()

    rerender(
      <BackgroundRecordInboxRow
        rowKey="background_record:bg_1"
        record={{
          recordId: 'bg_1',
          sourceSessionId: 'sess-cron',
          channelAnchor: 'owner:quiet',
          summary: '每日健康巡检已完成',
          gateStatus: 'coalesced_l1',
          createdAt: Date.now(),
          deliveredAt: null
        }}
        selected={false}
        onOpened={vi.fn()}
      />
    )
    expect(document.querySelector('[data-inbox-background-record="bg_1"]')).not.toBeNull()
    expect(screen.getByText('每日健康巡检已完成')).toBeInTheDocument()
  })

  it('B-01 & m-02: retains folded settled outbox receipt after items refresh removes it and hides redact button when non-resubmittable', async () => {
    rpcMock.mockResolvedValue({
      intentId: 'out_send_1',
      action: 'approve_send',
      gateStatus: 'delivered'
    })
    const { rerender } = render(
      <NativeChatOutboxCards
        items={[
          {
            intentId: 'out_send_1',
            kind: 'outbound_confirm',
            proposerSessionId: 'sess-primary-home',
            targetChannelAnchor: 'slack:#team',
            severity: 'L2',
            previewBody: 'Clean summary ready',
            privacyPassed: true,
            canRedactAndResubmit: false,
            interceptionReason: null,
            gateStatus: 'pending_confirm',
            createdAt: Date.now(),
            deliveredAt: null
          },
          {
            intentId: 'out_only_secret',
            kind: 'security_interception',
            proposerSessionId: 'sess-primary-home',
            targetChannelAnchor: 'slack:#team',
            severity: 'L2',
            previewBody: '[line left out: it looked like it held a secret]',
            privacyPassed: false,
            canRedactAndResubmit: false,
            interceptionReason: 'secret_detected',
            gateStatus: 'rejected_policy',
            createdAt: Date.now(),
            deliveredAt: null
          }
        ]}
      />
    )
    // Non-resubmittable interception hides redact button (discard-only)
    expect(document.querySelector('[data-outbox-redact-resubmit="out_only_secret"]')).toBeNull()
    expect(document.querySelector('[data-outbox-discard="out_only_secret"]')).not.toBeNull()

    fireEvent.click(
      document.querySelector('[data-outbox-confirm-send="out_send_1"]') as HTMLButtonElement
    )
    await waitFor(() => {
      expect(document.querySelector('[data-outbox-card-settled="sent"]')).not.toBeNull()
    })
    // Even after live snapshot refresh clears pending items, the folded settled receipt stays visible
    rerender(<NativeChatOutboxCards items={[]} />)
    expect(document.querySelector('[data-outbox-card-settled="sent"]')).not.toBeNull()
  })

  it('M-03: useHarnessInboxAttentionPolling fetches snapshot proactively when botsEnabled is true', async () => {
    rpcMock.mockResolvedValue({
      approvals: [chatlessProposal],
      outboxItems: [],
      backgroundRecords: [],
      pendingConfirmCount: 1
    })
    function DotPollingProbe(): null {
      useHarnessInboxAttentionPolling(true)
      return null
    }
    render(<DotPollingProbe />)
    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith({ kind: 'local' }, 'harness.inbox.snapshot', {})
    })
  })
})
