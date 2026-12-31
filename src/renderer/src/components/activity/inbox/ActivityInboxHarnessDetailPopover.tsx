// Right-side detail popover for unified Inbox approval, outbox, and background record items (Module 2).
import { useState } from 'react'
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Lock,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import {
  submitSecurityApprovalDecision,
  type SecurityApprovalCardItem
} from '@/components/native-chat/bot-items/decision-card/security-approval-client'
import {
  describeApprovalHumanDiff,
  jumpToHarnessOriginSession,
  resolveHarnessOutboxIntent,
  type InboxBackgroundRecordView,
  type InboxOutboxItemView
} from './harness-inbox-client'

type DetailPayload =
  | { kind: 'security_approval'; approval: SecurityApprovalCardItem }
  | { kind: 'outbox_intent'; item: InboxOutboxItemView }
  | { kind: 'background_record'; record: InboxBackgroundRecordView }

async function runOutboxResolveRequest(
  intentId: string,
  action: 'approve_send' | 'redact_and_resubmit' | 'discard'
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await resolveHarnessOutboxIntent({ intentId, action })
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, error }
  }
}

async function runApprovalDecisionRequest(input: {
  approvalId: string
  decision: 'approve' | 'reject'
  payloadDigest: string
}): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await submitSecurityApprovalDecision(input)
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, error }
  }
}

export function ActivityInboxHarnessDetailPopover({
  payload,
  open,
  onOpenChange,
  onResolved,
  renderAnchor
}: {
  payload: DetailPayload
  open: boolean
  onOpenChange: (open: boolean) => void
  onResolved?: () => void
  renderAnchor: () => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [submitting, setSubmitting] = useState(false)

  const renderBody = (): React.JSX.Element => {
    if (payload.kind === 'background_record') {
      const { record } = payload
      return (
        <div className="space-y-3 p-4 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3" aria-hidden />
              {t('activityInbox.harness.badge.silentArchive', 'Silent archive · Inbox only')}
            </span>
          </div>
          <p className="whitespace-pre-wrap leading-relaxed text-foreground">{record.summary}</p>
          <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <Clock className="size-3" aria-hidden />
            <span>
              {uiDateTimeFormat({
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit'
              }).format(record.createdAt)}
            </span>
          </div>
        </div>
      )
    }

    if (payload.kind === 'outbox_intent') {
      const { item } = payload
      const isInterception = item.kind === 'security_interception'
      const canRedact = item.canRedactAndResubmit !== false
      const runOutboxAction = async (
        action: 'approve_send' | 'redact_and_resubmit' | 'discard'
      ): Promise<void> => {
        setSubmitting(true)
        const outcome = await runOutboxResolveRequest(item.intentId, action)
        setSubmitting(false)
        if (outcome.ok) {
          onResolved?.()
          onOpenChange(false)
        } else {
          toast.error(
            outcome.error instanceof Error
              ? outcome.error.message
              : t(
                  'activityInbox.harness.outbox.actionFailed',
                  'Could not complete this action right now.'
                )
          )
        }
      }
      return (
        <div className="space-y-3 p-4 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-foreground">
              {t('activityInbox.harness.badge.dualCard', 'Inbox + Chat synced')}
            </span>
            {isInterception || !item.privacyPassed ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-2xs font-medium text-amber-700 dark:text-amber-300">
                <ShieldAlert className="size-3" aria-hidden />
                {t('activityInbox.harness.badge.securityInterception', 'Security interception')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="size-3" aria-hidden />
                {t('activityInbox.harness.badge.privacyPassed', 'Privacy check passed')}
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
              <Lock className="size-2.5" aria-hidden />
              {t('activityInbox.harness.badge.localOnly', 'Local device confirmation only')}
            </span>
          </div>

          <div className="rounded-lg border border-border/70 bg-muted/40 p-3 whitespace-pre-wrap break-words text-foreground">
            {item.previewBody}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-inbox-jump-to-chat={item.intentId}
              onClick={() => {
                jumpToHarnessOriginSession(item.proposerSessionId, item.intentId)
                onOpenChange(false)
              }}
            >
              {t('activityInbox.harness.goToChatConfirm', 'View & confirm in chat')}
              <ArrowRight className="ml-1 size-3" aria-hidden />
            </Button>

            <div className="flex items-center gap-1.5">
              {isInterception ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={submitting}
                    onClick={() => void runOutboxAction('discard')}
                  >
                    <Trash2 className="mr-1 size-3" aria-hidden />
                    {t('activityInbox.harness.outbox.discardNow', 'Discard directly')}
                  </Button>
                  {canRedact ? (
                    <Button
                      type="button"
                      size="xs"
                      disabled={submitting}
                      onClick={() => void runOutboxAction('redact_and_resubmit')}
                    >
                      {t(
                        'activityInbox.harness.outbox.redactAndReview',
                        'Remove sensitive text & re-review'
                      )}
                    </Button>
                  ) : null}
                </>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  disabled={submitting || !item.privacyPassed}
                  onClick={() => void runOutboxAction('approve_send')}
                >
                  <Send className="mr-1 size-3" aria-hidden />
                  {t('activityInbox.harness.outbox.confirmSend', 'Confirm & send')}
                </Button>
              )}
            </div>
          </div>
        </div>
      )
    }

    // security_approval
    const { approval } = payload
    const isChatOriginated = Boolean(approval.originSessionId)
    const diff = describeApprovalHumanDiff(approval, t)

    const decide = async (decision: 'approve' | 'reject'): Promise<void> => {
      setSubmitting(true)
      const outcome = await runApprovalDecisionRequest({
        approvalId: approval.approvalId,
        decision,
        payloadDigest: approval.payloadDigest
      })
      setSubmitting(false)
      if (outcome.ok) {
        toast.success(
          decision === 'approve'
            ? t('activityInbox.harness.proposalApprovedToast', 'Approved and applied.')
            : t('activityInbox.harness.proposalRejectedToast', 'Skipped — no changes were made.')
        )
        onResolved?.()
        onOpenChange(false)
      } else {
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t(
                'activityInbox.harness.outbox.actionFailed',
                'Could not complete this action right now.'
              )
        )
      }
    }

    return (
      <div className="space-y-3 p-4 text-xs" data-inbox-approval-detail={approval.approvalId}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-foreground">
            {isChatOriginated
              ? t('activityInbox.harness.badge.dualCard', 'Inbox + Chat synced')
              : t('activityInbox.harness.badge.inboxOnly', 'Inbox only · Does not interrupt chat')}
          </span>
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
            <Lock className="size-2.5" aria-hidden />
            {t('activityInbox.harness.badge.localOnly', 'Local device confirmation only')}
          </span>
        </div>

        <div className="font-medium text-foreground">{diff.title}</div>

        <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/35 p-3">
          <div className="text-2xs font-medium text-muted-foreground">
            {t('activityInbox.harness.diff.changesHeading', 'Proposed changes')}
          </div>
          <ul className="space-y-1">
            {diff.addedItems.map((line) => (
              <li
                key={line}
                className="flex items-start gap-1.5 text-emerald-700 dark:text-emerald-300"
              >
                <Plus className="mt-0.5 size-3 shrink-0" aria-hidden />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          <p className="pt-1 text-2xs leading-relaxed text-muted-foreground">{diff.impactScope}</p>
        </div>

        {isChatOriginated ? (
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="xs"
              data-inbox-jump-to-chat={approval.approvalId}
              onClick={() => {
                jumpToHarnessOriginSession(approval.originSessionId, approval.approvalId)
                onOpenChange(false)
              }}
            >
              {t('activityInbox.harness.goToChatConfirm', 'View & confirm in chat')}
              <ArrowRight className="ml-1 size-3" aria-hidden />
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={submitting}
              data-inbox-chatless-reject={approval.approvalId}
              onClick={() => void decide('reject')}
            >
              {t('activityInbox.harness.notNowButton', 'Not now')}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={submitting}
              data-inbox-chatless-approve={approval.approvalId}
              onClick={() => void decide('approve')}
            >
              <Check className="mr-1 size-3" aria-hidden />
              {t('activityInbox.harness.approveButton', 'Approve')}
            </Button>
          </div>
        )}
      </div>
    )
  }

  const headerTitle =
    payload.kind === 'background_record'
      ? t('activityInbox.harness.header.backgroundRecord', 'Background completion record')
      : payload.kind === 'outbox_intent'
        ? payload.item.kind === 'security_interception'
          ? t('activityInbox.harness.badge.securityInterception', 'Security interception')
          : t('activityInbox.harness.header.outboundConfirm', 'Outbound message confirmation')
        : payload.approval.originSessionId
          ? t('activityInbox.harness.header.chatApproval', 'Confirmation needed')
          : t('activityInbox.harness.header.systemProposal', 'Background suggestion')

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{renderAnchor()}</PopoverAnchor>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        className="w-[min(440px,calc(100vw-32px))] p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
            {headerTitle}
          </span>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t('common.close', 'Close')}
            onClick={() => onOpenChange(false)}
          >
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
        {renderBody()}
      </PopoverContent>
    </Popover>
  )
}
