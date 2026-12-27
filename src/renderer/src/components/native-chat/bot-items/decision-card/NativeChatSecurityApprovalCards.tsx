// Scheme A inline renderer for chat-originated security_approval_requests reusing NativeChatDecisionActionForm.
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatDecisionActionForm } from './NativeChatDecisionActionForm'
import {
  buildSecurityApprovalDecisions,
  securityApprovalCardSummary,
  submitSecurityApprovalDecision,
  useSecurityApprovalKindLabels,
  type SecurityApprovalCardItem
} from './security-approval-client'

export function NativeChatSecurityApprovalCards({
  approvals,
  onDecided
}: {
  approvals: readonly SecurityApprovalCardItem[]
  onDecided?: (approvalId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const kindLabels = useSecurityApprovalKindLabels()
  const [decidedIds, setDecidedIds] = useState<ReadonlySet<string>>(() => new Set())
  const visible = approvals.filter((item) => !decidedIds.has(item.approvalId))
  if (visible.length === 0) {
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
      {visible.map((item) => {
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
            <div className="flex items-center gap-2 border-b border-border/70 px-3.5 py-2.5">
              <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
              <span className="inline-flex shrink-0 items-center rounded-md bg-agent-question/12 px-1.5 py-0.5 text-2xs font-medium text-agent-question-text">
                {badgeLabel}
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
                  setDecidedIds((prev) => new Set([...prev, item.approvalId]))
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
