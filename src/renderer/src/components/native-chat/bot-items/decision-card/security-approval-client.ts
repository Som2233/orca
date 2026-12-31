// Scheme A security approval client: reads/decides security_approval_requests via harness.approvals.* (NEVER commentOnBotItem).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { BotItemDecision } from '../../../../../../shared/bots/bot-item-ask'

const LOCAL_RUNTIME = { kind: 'local' } as const

export const SECURITY_APPROVALS_CHANGED_EVENT = 'orca:security-approvals-changed'

export type SecurityApprovalCardKind =
  | 'capability_bundle_apply'
  | 'm3_action_grant'
  | 'skill_script_promotion'
  | 'standing_program_activate'

export type SecurityApprovalKindLabels = Readonly<Record<SecurityApprovalCardKind, string>>

const DEFAULT_SECURITY_APPROVAL_KIND_LABELS: SecurityApprovalKindLabels = {
  capability_bundle_apply: 'Capability bundle update',
  m3_action_grant: 'High-impact action grant',
  skill_script_promotion: 'Skill & script promotion',
  standing_program_activate: 'Standing program activation'
}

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

// Shared renderer subscription store so decision cards, sticky dock, and Wave 3 panels stay in real-time sync.
const securityApprovalListeners = new Set<() => void>()

export function subscribeSecurityApprovalsChanged(listener: () => void): () => void {
  securityApprovalListeners.add(listener)
  return () => {
    securityApprovalListeners.delete(listener)
  }
}

export function notifySecurityApprovalsChanged(): void {
  for (const listener of securityApprovalListeners) {
    try {
      listener()
    } catch {
      // Ignore subscriber errors
    }
  }
}

export async function listSecurityApprovals(params?: {
  status?: 'pending' | 'approved' | 'rejected' | 'expired'
  originSessionId?: string
  includeChatless?: boolean
}): Promise<SecurityApprovalCardItem[]> {
  const result = await callRuntimeRpc<{ approvals?: SecurityApprovalCardItem[] }>(
    LOCAL_RUNTIME,
    'harness.approvals.list',
    params ?? {}
  )
  return Array.isArray(result?.approvals) ? result.approvals : []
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
  notifySecurityApprovalsChanged()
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

export function useSecurityApprovalKindLabels(): SecurityApprovalKindLabels {
  const t = useTranslate()
  const capabilityBundle = t(
    'components.native-chat.decisionCard.securityApprovalKind.capability_bundle_apply',
    'Capability bundle update'
  )
  const m3Grant = t(
    'components.native-chat.decisionCard.securityApprovalKind.m3_action_grant',
    'High-impact action grant'
  )
  const skillPromotion = t(
    'components.native-chat.decisionCard.securityApprovalKind.skill_script_promotion',
    'Skill & script promotion'
  )
  const standingProgram = t(
    'components.native-chat.decisionCard.securityApprovalKind.standing_program_activate',
    'Standing program activation'
  )
  return useMemo(
    () => ({
      capability_bundle_apply: capabilityBundle,
      m3_action_grant: m3Grant,
      skill_script_promotion: skillPromotion,
      standing_program_activate: standingProgram
    }),
    [capabilityBundle, m3Grant, skillPromotion, standingProgram]
  )
}

export function securityApprovalCardSummary(
  item: SecurityApprovalCardItem,
  kindLabels?: Partial<SecurityApprovalKindLabels>
): string {
  const summary = item.decisionCard.summary
  if (typeof summary === 'string' && summary.trim()) {
    return summary.trim()
  }
  const title = item.decisionCard.title
  if (typeof title === 'string' && title.trim()) {
    return title.trim()
  }
  const kindLabel =
    kindLabels?.[item.approvalKind] ?? DEFAULT_SECURITY_APPROVAL_KIND_LABELS[item.approvalKind]
  const reason = item.decisionCard.reason
  if (typeof reason === 'string' && reason.trim()) {
    return `${kindLabel}: ${reason.trim()}`
  }
  return `${kindLabel} · ${item.targetRefId}`
}

export function useSessionSecurityApprovals(
  sessionId: string | null,
  options?: { includeChatless?: boolean }
): {
  approvals: SecurityApprovalCardItem[]
  refresh: () => void
} {
  const includeChatless = options?.includeChatless === true
  const [approvals, setApprovals] = useState<SecurityApprovalCardItem[]>([])
  const [reloadTick, setReloadTick] = useState(0)

  const refresh = useCallback(() => {
    setReloadTick((n) => n + 1)
  }, [])

  useEffect(() => {
    const unsubscribe = subscribeSecurityApprovalsChanged(refresh)
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return unsubscribe
    }
    const onFocus = (): void => refresh()
    const onVisibilityChange = (): void => {
      if (!document.hidden) {
        refresh()
      }
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener(SECURITY_APPROVALS_CHANGED_EVENT, onFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', onFocus)
      window.removeEventListener(SECURITY_APPROVALS_CHANGED_EVENT, onFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [refresh])

  useEffect(() => {
    if (!sessionId) {
      setApprovals([])
      return
    }
    let cancelled = false
    void listSecurityApprovals({
      status: 'pending',
      originSessionId: sessionId,
      ...(includeChatless ? { includeChatless: true } : {})
    })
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
  }, [includeChatless, sessionId, reloadTick])

  return { approvals, refresh }
}
