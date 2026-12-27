// Scheme A security approval client: reads/decides security_approval_requests via harness.approvals.* (NEVER commentOnBotItem).
import { useCallback, useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { BotItemDecision } from '../../../../../../shared/bots/bot-item-ask'

const LOCAL_RUNTIME = { kind: 'local' } as const

export type SecurityApprovalCardKind =
  | 'capability_bundle_apply'
  | 'm3_action_grant'
  | 'skill_script_promotion'
  | 'standing_program_activate'

export type SecurityApprovalCardItem = {
  approvalId: string
  approvalKind: SecurityApprovalCardKind
  targetRefId: string
  payloadDigest: string
  decisionCard: Record<string, unknown>
  mirrorToExternalIm: 0
  originSessionId: string | null
  originMessageId: string | null
  status: string
  decidedByCallerKind: string | null
  decidedAt: number | null
  expiresAt: number
  createdAt: number
}

export type SecurityApprovalSubmission = {
  decision: 'approve' | 'reject'
  note?: string
}

export async function listSecurityApprovals(params?: {
  status?: 'pending' | 'approved' | 'rejected' | 'expired'
  originSessionId?: string
  includeChatless?: boolean
}): Promise<SecurityApprovalCardItem[]> {
  const result = await callRuntimeRpc<{ approvals: SecurityApprovalCardItem[] }>(
    LOCAL_RUNTIME,
    'harness.approvals.list',
    params ?? {}
  )
  return result.approvals
}

/** Submits a security approval directly to `harness.approvals.decide` (never `commentOnBotItem`). */
export async function submitSecurityApprovalDecision(input: {
  approvalId: string
  decision: 'approve' | 'reject'
  payloadDigest: string
  note?: string
}): Promise<void> {
  await callRuntimeRpc(LOCAL_RUNTIME, 'harness.approvals.decide', {
    approvalId: input.approvalId,
    decision: input.decision,
    payloadDigest: input.payloadDigest,
    ...(input.note ? { note: input.note } : {})
  })
}

export function buildSecurityApprovalDecisions(labels: {
  question: string
  approveLabel: string
  approveDetail: string
  rejectLabel: string
  rejectDetail: string
}): BotItemDecision[] {
  return [
    {
      question: labels.question,
      replies: [
        { label: labels.approveLabel, detail: labels.approveDetail, recommended: true },
        { label: labels.rejectLabel, detail: labels.rejectDetail, recommended: false }
      ]
    }
  ]
}

/** Maps a decision-card choice label to `'approve' | 'reject'` for `harness.approvals.decide`. */
export function resolveSecurityApprovalChoice(
  selectedLabel: string | undefined,
  approveLabel: string
): 'approve' | 'reject' {
  if (!selectedLabel) {
    return 'reject'
  }
  return selectedLabel === approveLabel ? 'approve' : 'reject'
}

export function securityApprovalCardSummary(item: SecurityApprovalCardItem): string {
  const summary = item.decisionCard.summary
  if (typeof summary === 'string' && summary.trim()) {
    return summary.trim()
  }
  const title = item.decisionCard.title
  if (typeof title === 'string' && title.trim()) {
    return title.trim()
  }
  const reason = item.decisionCard.reason
  if (typeof reason === 'string' && reason.trim()) {
    return `${item.approvalKind}: ${reason.trim()}`
  }
  return `${item.approvalKind} · ${item.targetRefId}`
}

export function useSessionSecurityApprovals(sessionId: string | null): {
  approvals: SecurityApprovalCardItem[]
  refresh: () => void
} {
  const [approvals, setApprovals] = useState<SecurityApprovalCardItem[]>([])
  const [reloadTick, setReloadTick] = useState(0)

  const refresh = useCallback(() => {
    setReloadTick((n) => n + 1)
  }, [])

  useEffect(() => {
    if (!sessionId) {
      setApprovals([])
      return
    }
    let cancelled = false
    void listSecurityApprovals({ status: 'pending', originSessionId: sessionId })
      .then((rows) => {
        if (!cancelled) {
          setApprovals(rows)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setApprovals([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, reloadTick])

  return { approvals, refresh }
}
