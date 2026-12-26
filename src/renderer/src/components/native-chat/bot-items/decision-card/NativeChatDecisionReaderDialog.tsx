import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../../shared/bot-types'
import { formatBotItemNumber } from '../../../../../../shared/bots/bot-items'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { BotItemCommentImages } from '@/components/bots/items/BotItemCommentImages'
import { NativeChatMessageTimestamp } from '../../messages/rows/NativeChatMessageTimestamp'
import type { DecisionCardViewState } from './decision-card-state'
import { NativeChatDecisionActionForm } from './NativeChatDecisionActionForm'
import { useDecisionCardDraft } from './use-decision-card-draft'

function badgeToneClass(status: DecisionCardViewState['status']): string {
  switch (status) {
    case 'active':
    case 'submitting':
      return 'bg-agent-question/12 text-agent-question-text'
    case 'answered':
      return 'bg-status-success-background text-status-success'
    case 'superseded':
    case 'closed_unanswered':
      return 'bg-muted text-muted-foreground'
  }
}

export function decisionCardBadgeLabel(
  state: DecisionCardViewState,
  t: ReturnType<typeof useTranslate>
): string {
  switch (state.status) {
    case 'active':
    case 'submitting':
      return t('components.native-chat.decisionCard.badgePending', 'Decision needed')
    case 'answered':
      return t('components.native-chat.decisionCard.badgeAnswered', 'Decided')
    case 'superseded':
      return t('components.native-chat.decisionCard.badgeSuperseded', 'Question updated')
    case 'closed_unanswered':
      if (state.itemStatus === 'canceled') {
        return t('components.native-chat.decisionCard.badgeCanceled', 'Canceled')
      }
      if (state.itemStatus === 'done') {
        return t('components.native-chat.decisionCard.badgeDone', 'Completed')
      }
      return t('components.native-chat.decisionCard.badgeResolved', 'No longer needed')
  }
}

export function decisionCardAnswerSummaryText(
  state: DecisionCardViewState,
  t: ReturnType<typeof useTranslate>
): string | null {
  const summary = state.answerSummary
  if (!summary) {
    return null
  }
  switch (summary.kind) {
    case 'selected':
      return t('components.native-chat.decisionCard.selectedSummary', 'Selected: {{answer}}', {
        answer: summary.answer
      })
    case 'custom':
      return t('components.native-chat.decisionCard.customAnswerSummary', 'Replied: {{answer}}', {
        answer: summary.answer
      })
    case 'multi':
      return summary.skipped > 0
        ? t(
            'components.native-chat.decisionCard.multiAnsweredWithSkipSummary',
            'Decided {{count}}, skipped {{skipped}}',
            { count: summary.count, skipped: summary.skipped }
          )
        : t(
            'components.native-chat.decisionCard.multiAnsweredSummary',
            'Decided {{count}} questions',
            { count: summary.count }
          )
  }
}

export function NativeChatDecisionReaderDialog({
  open,
  onOpenChange,
  bot,
  itemBot,
  itemUid,
  state,
  draftKey,
  onSubmitted
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  bot: Bot | null
  itemBot: BotRef | null
  itemUid: string
  state: DecisionCardViewState
  draftKey: string
  onSubmitted?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { draft } = useDecisionCardDraft(draftKey)
  const isActionable = state.status === 'active' || state.status === 'submitting'
  const badgeLabel = decisionCardBadgeLabel(state, t)
  const summaryText = decisionCardAnswerSummaryText(state, t)
  const headingTitle =
    state.itemNumber !== null
      ? `${formatBotItemNumber(state.itemNumber)} · ${state.itemTitle}`
      : state.itemTitle
  const sourceLabel =
    state.sourceBadge === 'automation'
      ? t('components.native-chat.decisionCard.sourceAutomation', 'From automation')
      : state.sourceBadge === 'closed_chat'
        ? t('components.native-chat.decisionCard.sourceClosedChat', 'Original chat closed')
        : null
  const sourceTitle =
    state.sourceBadge === 'automation' && state.sourceTitle
      ? t(
          'components.native-chat.decisionCard.sourceAutomationNamed',
          'From automation: {{title}}',
          { title: state.sourceTitle }
        )
      : sourceLabel

  return (
    <Dialog open={open} onOpenChange={(next) => !draft.submitting && onOpenChange(next)}>
      <DialogContent
        surface="opaque-panel"
        phoneSheet
        busy={draft.submitting}
        showCloseButton={false}
        className="flex h-[min(86vh,860px)] w-[min(920px,calc(100vw-3rem))] flex-col overflow-hidden sm:max-w-[920px]"
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-border px-5 py-3.5">
          {bot ? <BotAvatar bot={bot} className="size-5 shrink-0 rounded-full" /> : null}
          {bot ? (
            <span className="shrink-0 text-xs font-medium text-muted-foreground">{bot.name}</span>
          ) : null}
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium',
              badgeToneClass(state.status)
            )}
          >
            {badgeLabel}
          </span>
          <DialogTitle size="compact" className="min-w-0 flex-1">
            <span className="block truncate text-chat-foreground-strong">{headingTitle}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">{badgeLabel}</DialogDescription>
          {sourceLabel ? (
            <span
              title={sourceTitle ?? undefined}
              className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground"
            >
              {sourceLabel}
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={draft.submitting}
            aria-label={t('components.native-chat.decisionCard.readerClose', 'Close reader')}
            onClick={() => onOpenChange(false)}
            className="shrink-0"
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>

        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {state.bodyMarkdown.trim() ? (
            <BotItemMarkdown text={state.bodyMarkdown} className="text-sm text-chat-foreground" />
          ) : null}
          {state.images.length > 0 ? <BotItemCommentImages images={state.images} inChat /> : null}
          {!isActionable &&
          state.answerSummary?.kind === 'multi' &&
          state.answerSummary.details.length > 0 ? (
            <div className="mt-4 flex flex-col gap-1.5 border-t border-border pt-3">
              {state.answerSummary.details.map((entry) => (
                <div key={entry.question} className="text-xs text-chat-foreground">
                  <span className="font-medium text-chat-foreground-strong">{entry.question}</span>
                  {' · '}
                  <span className="text-muted-foreground">
                    {entry.answer ?? t('components.native-chat.question.skip', 'Skip')}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="scrollbar-sleek max-h-[38vh] shrink-0 overflow-y-auto border-t border-border bg-muted/40 px-6 py-4">
          {isActionable ? (
            <NativeChatDecisionActionForm
              bot={itemBot}
              itemUid={itemUid}
              questionId={state.questionId}
              decisions={state.decisions}
              draftKey={draftKey}
              keyboardShortcutActive={open}
              cardFocused={open}
              onSubmitted={() => {
                onSubmitted?.()
                onOpenChange(false)
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium text-chat-foreground">
                  {t(
                    'components.native-chat.decisionCard.readerArchivedNotice',
                    'Archived decision record (read-only)'
                  )}
                </span>
                {summaryText ? (
                  <span className="text-chat-foreground">{summaryText}</span>
                ) : state.status === 'superseded' ? (
                  <span>
                    {t(
                      'components.native-chat.decisionCard.supersededHint',
                      'Replaced by a newer question on this item.'
                    )}
                  </span>
                ) : state.closeNote ? (
                  <span>{state.closeNote}</span>
                ) : null}
              </div>
              {state.answeredAt ? (
                <NativeChatMessageTimestamp
                  timestamp={state.answeredAt}
                  className="shrink-0 text-2xs text-muted-foreground"
                />
              ) : null}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
