// Inline dual cards in conversations for outbound send confirmations & privacy/security interceptions (Module 2).
import { useState } from 'react'
import { CheckCircle2, Lock, Send, ShieldAlert, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  resolveHarnessOutboxIntent,
  type InboxOutboxItemView
} from '@/components/activity/inbox/harness-inbox-client'

type SettledOutboxReceipt = {
  intentId: string
  targetChannelAnchor: string
  outcome: 'sent' | 'discarded'
}

async function runInlineOutboxResolve(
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

export function NativeChatOutboxCards({
  items
}: {
  items: readonly InboxOutboxItemView[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [settledReceipts, setSettledReceipts] = useState<readonly SettledOutboxReceipt[]>([])

  const settledIds = new Set(settledReceipts.map((entry) => entry.intentId))
  const pendingVisible = items.filter(
    (item) => item.intentId.length > 0 && !settledIds.has(item.intentId)
  )
  if (pendingVisible.length === 0 && settledReceipts.length === 0) {
    return null
  }

  const handleAction = async (
    item: InboxOutboxItemView,
    action: 'approve_send' | 'redact_and_resubmit' | 'discard'
  ): Promise<void> => {
    setBusyId(item.intentId)
    const outcome = await runInlineOutboxResolve(item.intentId, action)
    setBusyId(null)
    if (!outcome.ok) {
      toast.error(
        outcome.error instanceof Error
          ? outcome.error.message
          : t(
              'activityInbox.harness.outbox.actionFailed',
              'Could not complete this action right now.'
            )
      )
      return
    }
    if (action === 'approve_send') {
      setSettledReceipts((prev) => [
        ...prev.filter((entry) => entry.intentId !== item.intentId),
        { intentId: item.intentId, targetChannelAnchor: item.targetChannelAnchor, outcome: 'sent' }
      ])
      toast.success(
        t('activityInbox.harness.outbox.sentToast', 'Message sent after local confirmation.')
      )
    } else if (action === 'redact_and_resubmit') {
      toast.success(
        t(
          'activityInbox.harness.outbox.resubmittedToast',
          'Sensitive text removed. Ready for your final send confirmation.'
        )
      )
    } else {
      setSettledReceipts((prev) => [
        ...prev.filter((entry) => entry.intentId !== item.intentId),
        {
          intentId: item.intentId,
          targetChannelAnchor: item.targetChannelAnchor,
          outcome: 'discarded'
        }
      ])
      toast.info(t('activityInbox.harness.outbox.discardedToast', 'Outbound message discarded.'))
    }
  }

  return (
    <div data-native-chat-outbox-cards="" className="mt-2 flex flex-col gap-2">
      {settledReceipts.map((receipt) => (
        <div
          key={`settled:${receipt.intentId}`}
          data-outbox-card-id={receipt.intentId}
          data-outbox-card-settled={receipt.outcome}
          className="flex w-full max-w-(--chat-content-max-width) items-center gap-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
        >
          <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {receipt.outcome === 'sent'
              ? t('activityInbox.harness.outbox.settledSent', 'Confirmed and sent to {{target}}', {
                  target: receipt.targetChannelAnchor
                })
              : t('activityInbox.harness.outbox.settledDiscarded', 'Discarded outbound message')}
          </span>
        </div>
      ))}

      {pendingVisible.map((item) => {
        const isInterception = item.kind === 'security_interception'
        const canRedact = item.canRedactAndResubmit !== false
        const isBusy = busyId === item.intentId

        return (
          <div
            key={item.intentId}
            data-decision-card-unanchored-uid={item.intentId}
            data-outbox-card-id={item.intentId}
            data-outbox-card-kind={item.kind}
            role="group"
            className={cn(
              'w-full max-w-(--chat-content-max-width) rounded-xl border bg-card text-xs text-card-foreground shadow-xs',
              isInterception || !item.privacyPassed
                ? 'border-amber-500/45'
                : 'border-agent-question/35'
            )}
          >
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 px-3.5 py-2.5">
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
              <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                <Lock className="size-2.5" aria-hidden />
                {t('activityInbox.harness.badge.localOnly', 'Local device confirmation only')}
              </span>
              <span className="ml-auto truncate text-2xs text-muted-foreground">
                {item.targetChannelAnchor}
              </span>
            </div>

            <div className="space-y-2.5 p-3.5">
              {isInterception ? (
                <p className="text-amber-800 dark:text-amber-200">
                  {item.interceptionReason === 'secret_detected'
                    ? t(
                        'activityInbox.harness.outbox.secretBlockedReason',
                        'Blocked automatically because sensitive credentials or tokens were detected in the message.'
                      )
                    : t(
                        'activityInbox.harness.outbox.policyBlockedReason',
                        'Blocked automatically because this external destination requires your review.'
                      )}
                </p>
              ) : (
                <p className="text-muted-foreground">
                  {t(
                    'activityInbox.harness.outbox.confirmPrompt',
                    'Review the outgoing message below before sending externally.'
                  )}
                </p>
              )}

              <div className="rounded-lg border border-border/70 bg-muted/40 p-2.5 whitespace-pre-wrap break-words text-foreground">
                {item.previewBody}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {isInterception ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      data-outbox-discard={item.intentId}
                      onClick={() => void handleAction(item, 'discard')}
                    >
                      <Trash2 className="mr-1 size-3" aria-hidden />
                      {t('activityInbox.harness.outbox.discardNow', 'Discard directly')}
                    </Button>
                    {canRedact ? (
                      <Button
                        type="button"
                        size="xs"
                        disabled={isBusy}
                        data-outbox-redact-resubmit={item.intentId}
                        onClick={() => void handleAction(item, 'redact_and_resubmit')}
                      >
                        {t(
                          'activityInbox.harness.outbox.redactAndReview',
                          'Remove sensitive text & re-review'
                        )}
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      data-outbox-cancel={item.intentId}
                      onClick={() => void handleAction(item, 'discard')}
                    >
                      {t('activityInbox.harness.outbox.cancelSend', 'Cancel send')}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={isBusy || !item.privacyPassed}
                      data-outbox-confirm-send={item.intentId}
                      onClick={() => void handleAction(item, 'approve_send')}
                    >
                      <Send className="mr-1 size-3" aria-hidden />
                      {t('activityInbox.harness.outbox.confirmSend', 'Confirm & send')}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
