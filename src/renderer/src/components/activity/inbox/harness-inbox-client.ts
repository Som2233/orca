// Shared reactive client for the unified Inbox & Approval Hub (Module 2):
// Bridges harness.inbox.snapshot, harness.outbox.resolve, security approvals, and real-time unread counts.
import { useEffect, useSyncExternalStore } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { targetBotDecisionCard } from '@/lib/agent-session/open/bot-link-item-target'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import {
  notifySecurityApprovalsChanged,
  subscribeSecurityApprovalsChanged,
  type SecurityApprovalCardItem
} from '@/components/native-chat/bot-items/decision-card/security-approval-client'

export { describeApprovalHumanDiff, type ApprovalHumanDiff } from './harness-approval-diff'

const LOCAL_RUNTIME = { kind: 'local' } as const
const POLL_INTERVAL_MS = 8_000

export type InboxOutboxItemView = {
  intentId: string
  kind: 'outbound_confirm' | 'security_interception'
  proposerSessionId: string
  targetChannelAnchor: string
  severity: string
  previewBody: string
  privacyPassed: boolean
  canRedactAndResubmit?: boolean
  interceptionReason: 'secret_detected' | 'unanchored_channel' | 'policy_blocked' | null
  gateStatus: string
  createdAt: number
  deliveredAt: number | null
}

export type InboxBackgroundRecordView = {
  recordId: string
  sourceSessionId: string
  channelAnchor: string
  summary: string
  gateStatus: string
  createdAt: number
  deliveredAt: number | null
}

export type HarnessInboxSnapshotView = {
  approvals: SecurityApprovalCardItem[]
  outboxItems: InboxOutboxItemView[]
  backgroundRecords: InboxBackgroundRecordView[]
  pendingConfirmCount: number
}

export type OutboxResolveAction = 'approve_send' | 'redact_and_resubmit' | 'discard'

export const EMPTY_HARNESS_INBOX_SNAPSHOT: HarnessInboxSnapshotView = {
  approvals: [],
  outboxItems: [],
  backgroundRecords: [],
  pendingConfirmCount: 0
}

let cachedSnapshot: HarnessInboxSnapshotView = EMPTY_HARNESS_INBOX_SNAPSHOT
let inflight: Promise<HarnessInboxSnapshotView> | null = null
let activeSubscribers = 0
let stopPoll: (() => void) | null = null
let stopSecuritySub: (() => void) | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeHarnessInboxChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getCachedHarnessInboxSnapshot(): HarnessInboxSnapshotView {
  return cachedSnapshot
}

export function readCachedHarnessInboxPendingCount(): number {
  return cachedSnapshot.pendingConfirmCount
}

export function setHarnessInboxSnapshotForTests(snapshot: HarnessInboxSnapshotView): void {
  cachedSnapshot = snapshot
  emit()
}

export async function fetchHarnessInboxSnapshot(): Promise<HarnessInboxSnapshotView> {
  if (inflight) {
    return inflight
  }
  const req = callRuntimeRpc<Partial<HarnessInboxSnapshotView>>(
    LOCAL_RUNTIME,
    'harness.inbox.snapshot',
    {}
  )
    .then((next) => {
      cachedSnapshot = {
        approvals: Array.isArray(next?.approvals) ? next.approvals : [],
        outboxItems: Array.isArray(next?.outboxItems) ? next.outboxItems : [],
        backgroundRecords: Array.isArray(next?.backgroundRecords) ? next.backgroundRecords : [],
        pendingConfirmCount:
          typeof next?.pendingConfirmCount === 'number' ? next.pendingConfirmCount : 0
      }
      emit()
      return cachedSnapshot
    })
    .catch(() => cachedSnapshot)
    .finally(() => {
      if (inflight === req) {
        inflight = null
      }
    })
  inflight = req
  return req
}

export async function resolveHarnessOutboxIntent(input: {
  intentId: string
  action: OutboxResolveAction
  sanitizedBody?: string
}): Promise<void> {
  await callRuntimeRpc(LOCAL_RUNTIME, 'harness.outbox.resolve', {
    intentId: input.intentId,
    action: input.action,
    ...(input.sanitizedBody ? { sanitizedBody: input.sanitizedBody } : {})
  })
  await fetchHarnessInboxSnapshot()
  notifySecurityApprovalsChanged()
}

function attachInboxPolling(): () => void {
  activeSubscribers += 1
  if (activeSubscribers === 1) {
    void fetchHarnessInboxSnapshot()
    stopSecuritySub = subscribeSecurityApprovalsChanged(() => {
      void fetchHarnessInboxSnapshot()
    })
    stopPoll = installWindowVisibilityInterval({
      intervalMs: POLL_INTERVAL_MS,
      slowWhileUnfocused: true,
      run: () => {
        void fetchHarnessInboxSnapshot()
      }
    })
  }
  return () => {
    activeSubscribers = Math.max(0, activeSubscribers - 1)
    if (activeSubscribers === 0) {
      stopSecuritySub?.()
      stopSecuritySub = null
      stopPoll?.()
      stopPoll = null
    }
  }
}

export function useHarnessInboxSnapshot(): HarnessInboxSnapshotView {
  const snapshot = useSyncExternalStore(
    subscribeHarnessInboxChanged,
    getCachedHarnessInboxSnapshot,
    getCachedHarnessInboxSnapshot
  )
  useEffect(() => attachInboxPolling(), [])
  return snapshot
}

/** Keeps Inbox unread dot hydrated across all top-level views while bots are enabled (M-03). */
export function useHarnessInboxAttentionPolling(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    return attachInboxPolling()
  }, [enabled])
}

/** Jumps from an Inbox dual-card item directly to the originating conversation and highlights its inline card. */
export function jumpToHarnessOriginSession(sessionId: string | null, cardId: string): boolean {
  if (!sessionId) {
    return false
  }
  targetBotDecisionCard(sessionId, {
    itemUid: cardId,
    questionId: cardId
  })
  const state = useAppStore.getState()
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const match = tabs.find(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
    if (match) {
      appStoreActions.setActiveWorktree(worktreeId)
      return activateStructuredAgentSessionTab({
        worktreeId,
        tabId: match.id,
        sessionId,
        flashPane: true
      })
    }
  }
  return false
}
