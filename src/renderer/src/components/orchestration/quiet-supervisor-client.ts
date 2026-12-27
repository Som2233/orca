// Client & navigation helpers for QuietSupervisorPanel (SRC-35).
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { targetBotDecisionCard } from '@/lib/agent-session/open/bot-link-item-target'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { SecurityApprovalCardItem } from '../native-chat/bot-items/decision-card/security-approval-client'

const LOCAL_RUNTIME = { kind: 'local' } as const

export type SupervisorActiveLeaseView = {
  askId: string
  dispatchId: string | null
  targetBot: string
  targetChatId: string
  primarySurfaceKind: string
  surfaceLockKey: string | null
  slaTier: string
  state: string
  slaDeadlineAt: number
  heartbeatAt: number
}

export type SupervisorBriefingView = {
  intentId: string
  targetChannelAnchor: string
  severity: string
  renderedBody: string
  gateStatus: string
  createdAt: number
}

export type SupervisorMemoryWatermarkView = {
  scope: string
  indexLines: number
  maxIndexLines: number
  wikiPages: number
  maxWikiPages: number
  overLimit: boolean
}

export type QuietSupervisorSnapshotView = {
  pendingApprovals: SecurityApprovalCardItem[]
  activeLeases: SupervisorActiveLeaseView[]
  memoryWatermarks: {
    scopes: SupervisorMemoryWatermarkView[]
    sharedIndexLines: number
    maxSharedIndexLines: number
    sharedOverLimit: boolean
  }
  coalescedBriefings: SupervisorBriefingView[]
  casDeliverableCount: number
}

export const EMPTY_SUPERVISOR_SNAPSHOT: QuietSupervisorSnapshotView = {
  pendingApprovals: [],
  activeLeases: [],
  memoryWatermarks: {
    scopes: [],
    sharedIndexLines: 0,
    maxSharedIndexLines: 30,
    sharedOverLimit: false
  },
  coalescedBriefings: [],
  casDeliverableCount: 0
}

export async function fetchQuietSupervisorSnapshot(): Promise<QuietSupervisorSnapshotView> {
  try {
    return await callRuntimeRpc<QuietSupervisorSnapshotView>(
      LOCAL_RUNTIME,
      'harness.supervisor.snapshot',
      {}
    )
  } catch {
    return EMPTY_SUPERVISOR_SNAPSHOT
  }
}

export function hasSupervisorAttentionItems(snapshot: QuietSupervisorSnapshotView): boolean {
  const hasOverLimitWatermark =
    snapshot.memoryWatermarks.sharedOverLimit ||
    snapshot.memoryWatermarks.scopes.some((scope) => scope.overLimit)
  return (
    snapshot.pendingApprovals.length > 0 ||
    snapshot.activeLeases.length > 0 ||
    snapshot.coalescedBriefings.length > 0 ||
    hasOverLimitWatermark
  )
}

/** Jumps to the originating conversation's inline NativeChatDecisionCard for a chat-originated approval. */
export function jumpToApprovalOriginSession(approval: SecurityApprovalCardItem): boolean {
  if (!approval.originSessionId) {
    return false
  }
  targetBotDecisionCard(approval.originSessionId, {
    itemUid: approval.approvalId,
    questionId: approval.approvalId
  })
  const state = useAppStore.getState()
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const match = tabs.find(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === approval.originSessionId
    )
    if (match) {
      appStoreActions.setActiveWorktree(worktreeId)
      return activateStructuredAgentSessionTab({
        worktreeId,
        tabId: match.id,
        sessionId: approval.originSessionId,
        flashPane: true
      })
    }
  }
  return false
}
