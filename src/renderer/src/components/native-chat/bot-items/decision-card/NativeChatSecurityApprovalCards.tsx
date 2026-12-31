// Scheme A inline renderer for chat-originated security_approval_requests reusing NativeChatDecisionActionForm.
import { useState } from 'react'
import { CheckCircle2, Lock } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatDecisionActionForm } from './NativeChatDecisionActionForm'
import {
  buildSecurityApprovalDecisions,
  securityApprovalCardSummary,
  submitSecurityApprovalDecision,
  useSecurityApprovalKindLabels,
  type SecurityApprovalCardItem
} from './security-approval-client'

type SettledApprovalReceipt = {
  approvalId: string
  heading: string
  outcome: 'approve' | 'reject'
}

export function NativeChatSecurityApprovalCards({
  approvals,
  onDecided
}: {
  approvals: readonly SecurityApprovalCardItem[]
  onDecided?: (approvalId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const kindLabels = useSecurityApprovalKindLabels()
  const [settledReceipts, setSettledReceipts] = useState<readonly SettledApprovalReceipt[]>([])

  const settledIds = new Set(settledReceipts.map((entry) => entry.approvalId))
  const pendingApprovals = approvals.filter((item) => !settledIds.has(item.approvalId))

  if (pendingApprovals.length === 0 && settledReceipts.length === 0) {
    return null
  }

  const badgeLabel = t(
    'components.native-chat.decisionCard.securityApprovalBadge',
    'Security approval'
  )
  const approveLabel = t('components.native-chat.decisionCard.securityApprove', 'Approve')
  const rejectLabel = t('components.native-chat.decisionCard.securityReject', 'Reject')
  const decisions = buildSecurityApprovalDecisions({
    question: t(
      'components.native-chat.decisionCard.securityApprovalQuestion',
      'Approve this security-gated action?'
    ),
    approveLabel,
    approveDetail: t(
      'components.native-chat.decisionCard.securityApproveDetail',
      'Verify payload digest and activate this security approval.'
    ),
    rejectLabel,
    rejectDetail: t(
      'components.native-chat.decisionCard.securityRejectDetail',
      'Deny this request without applying changes.'
    )
  })

  return (
    <div data-security-approval-card-list="" className="mt-3 flex flex-col gap-2">
      {settledReceipts.map((receipt) => (
        <div
          key={`settled:${receipt.approvalId}`}
          data-security-approval-id={receipt.approvalId}
          data-decision-card-status="settled"
          className="flex w-full max-w-(--chat-content-max-width) items-center gap-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
        >
          <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{receipt.heading}</span>
          <span className="shrink-0 text-2xs font-medium text-foreground">
            {receipt.outcome === 'approve'
              ? t('activityInbox.harness.settledApproved', 'Approved')
              : t('activityInbox.harness.settledRejected', 'Not applied')}
          </span>
        </div>
      ))}

      {pendingApprovals.map((item) => {
        const heading = securityApprovalCardSummary(item, kindLabels)
        return (
          <div
            key={item.approvalId}
            data-decision-card-unanchored-uid={item.approvalId}
            data-security-approval-id={item.approvalId}
            data-decision-card-status="active"
            role="group"
            aria-label={`${badgeLabel}: ${heading}`}
            className="@container/card w-full max-w-(--chat-content-max-width) rounded-xl border border-agent-question/35 bg-card text-sm text-card-foreground shadow-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 px-3.5 py-2.5">
              <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
              <span className="inline-flex shrink-0 items-center rounded-md bg-agent-question/12 px-1.5 py-0.5 text-2xs font-medium text-agent-question-text">
                {badgeLabel}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                <Lock className="size-2.5" aria-hidden />
                {t('activityInbox.harness.badge.localOnly', 'Local device confirmation only')}
              </span>
              <span
                title={heading}
                className="min-w-0 flex-1 truncate text-xs font-medium text-chat-foreground-strong"
              >
                {heading}
              </span>
            </div>
            <div className="p-3.5">
              <NativeChatDecisionActionForm
                bot={null}
                itemUid={item.approvalId}
                questionId={item.approvalId}
                decisions={decisions}
                draftKey={`security-approval:${item.approvalId}`}
                keyboardShortcutActive={false}
                securityApproveLabel={approveLabel}
                onSubmitSecurityApproval={async ({ decision, note }) => {
                  await submitSecurityApprovalDecision({
                    approvalId: item.approvalId,
                    decision,
                    payloadDigest: item.payloadDigest,
                    note
                  })
                  setSettledReceipts((prev) => [
                    ...prev.filter((entry) => entry.approvalId !== item.approvalId),
                    { approvalId: item.approvalId, heading, outcome: decision }
                  ])
                  onDecided?.(item.approvalId)
                }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}
