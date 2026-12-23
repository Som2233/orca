import { ArrowDown, Check, Maximize2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botItemQuestionLine } from '../../../../../../shared/bots/bot-item-ask'
import type { NativeChatBotAskedItem } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { BotItemCommentImages } from '@/components/bots/items/BotItemCommentImages'
import { NativeChatMessageTimestamp } from '../../messages/rows/NativeChatMessageTimestamp'
import type { DecisionCardViewState } from './decision-card-state'
import { useNativeChatDecisionCardHost } from './native-chat-decision-card-context'

export function NativeChatDecisionArchivedCard({
  asked,
  state,
  badgeLabel,
  headingTitle,
  summaryText,
  sourceLabel,
  sourceTooltip,
  isPulsing,
  planOpen,
  onTogglePlan,
  onOpenReader
}: {
  asked: NativeChatBotAskedItem
  state: DecisionCardViewState
  badgeLabel: string
  headingTitle: string
  summaryText: string | null
  sourceLabel: string | null
  sourceTooltip: string | null
  isPulsing: boolean
  planOpen: boolean
  onTogglePlan: () => void
  onOpenReader: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useNativeChatDecisionCardHost()
  const timestamp = state.answeredAt ?? state.askedAt

  return (
    <div
      role="group"
      aria-label={`${badgeLabel}: ${headingTitle}`}
      data-bot-needs-you=""
      data-bot-needs-you-state="resolved"
      data-decision-card-uid={asked.uid}
      data-decision-card-question-id={state.questionId ?? ''}
      data-decision-card-status={state.status}
      className={cn(
        '@container/card w-full max-w-(--chat-content-max-width) rounded-xl border border-border bg-card text-sm text-card-foreground shadow-xs',
        isPulsing && 'native-chat-decision-card-pulse'
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2.5">
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium',
            state.status === 'answered'
              ? 'bg-status-success-background text-status-success'
              : 'bg-muted text-muted-foreground'
          )}
        >
          {state.status === 'answered' ? (
            <Check className="size-3 shrink-0" aria-hidden />
          ) : state.status === 'superseded' ? (
            <RefreshCw className="size-3 shrink-0" aria-hidden />
          ) : null}
          {badgeLabel}
        </span>
        <span className="min-w-0 truncate text-xs font-medium text-chat-foreground">
          {headingTitle}
        </span>
        {sourceLabel ? (
          <span
            title={sourceTooltip ?? undefined}
            className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground"
          >
            {sourceLabel}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {timestamp ? (
            <NativeChatMessageTimestamp
              timestamp={timestamp}
              className="mr-1 text-2xs text-muted-foreground"
            />
          ) : null}
          {state.status === 'superseded' && state.latestQuestionId && host ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                host.jumpToDecisionCard({
                  itemUid: asked.uid,
                  questionId: state.latestQuestionId
                })
              }
            >
              <span className="text-agent-question-text">
                {t(
                  'components.native-chat.decisionCard.jumpToLatestQuestion',
                  'Jump to latest question'
                )}
              </span>
              <ArrowDown className="size-3 shrink-0 text-agent-question-text" aria-hidden />
            </Button>
          ) : null}
          <Button type="button" variant="ghost-muted" size="xs" onClick={onTogglePlan}>
            {planOpen
              ? t('components.native-chat.decisionCard.hideOriginalPlan', 'Hide details')
              : t('components.native-chat.decisionCard.viewOriginalPlan', 'View details')}
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t(
                  'components.native-chat.decisionCard.openReaderTooltip',
                  'Open wide reader and decision view'
                )}
                onClick={onOpenReader}
              >
                <Maximize2 className="size-3.5" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t(
                'components.native-chat.decisionCard.openReaderTooltip',
                'Open wide reader and decision view'
              )}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className="border-t border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
        {summaryText ? (
          <p className="break-words text-chat-foreground">{summaryText}</p>
        ) : state.status === 'superseded' ? (
          <p>
            {t(
              'components.native-chat.decisionCard.supersededHint',
              'Replaced by a newer question on this item.'
            )}
          </p>
        ) : state.closeNote ? (
          <p className="break-words">{state.closeNote}</p>
        ) : (
          <p className="truncate">{botItemQuestionLine(asked.question)}</p>
        )}
      </div>

      {planOpen ? (
        <div className="flex flex-col gap-2 border-t border-border px-3 py-3">
          {state.bodyMarkdown.trim() ? (
            <BotItemMarkdown text={state.bodyMarkdown} className="text-sm text-chat-foreground" />
          ) : null}
          {state.images.length > 0 ? <BotItemCommentImages images={state.images} inChat /> : null}
          {state.answerSummary?.kind === 'multi' && state.answerSummary.details.length > 0 ? (
            <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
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
      ) : null}
    </div>
  )
}
