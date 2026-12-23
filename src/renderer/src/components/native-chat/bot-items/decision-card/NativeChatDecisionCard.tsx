import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  isDecisionCardPulsing,
  useDecisionCardPulseTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import type { Bot } from '../../../../../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../../../../../shared/bots/bot-items'
import type { NativeChatBotAskedItem } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { BotItemCommentImages } from '@/components/bots/items/BotItemCommentImages'
import { useBotItemLiveSnapshot } from '../bot-item-live-read'
import { deriveDecisionCardState } from './decision-card-state'
import { NativeChatDecisionActionForm } from './NativeChatDecisionActionForm'
import { NativeChatDecisionArchivedCard } from './NativeChatDecisionArchivedCard'
import {
  decisionCardAnswerSummaryText,
  decisionCardBadgeLabel,
  NativeChatDecisionReaderDialog
} from './NativeChatDecisionReaderDialog'
import { useNativeChatDecisionCardHost } from './native-chat-decision-card-context'
import {
  clearDecisionCardDraft,
  decisionCardDraftKey,
  EMPTY_DECISION_CARD_DRAFT,
  useDecisionCardDraft
} from './use-decision-card-draft'

const COLLAPSE_THRESHOLD_PX = 280

export function NativeChatDecisionCard({
  asked,
  bot,
  itemBot,
  fallbackItem = null,
  onSubmitted
}: {
  asked: NativeChatBotAskedItem
  bot: Bot | null
  itemBot: BotRef | null
  fallbackItem?: BotItem | null
  onSubmitted?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useNativeChatDecisionCardHost()
  const liveSnapshot = useBotItemLiveSnapshot(itemBot, asked.uid)
  const liveItem = liveSnapshot.item ?? fallbackItem

  const botKey = itemBot ? botRefKey(itemBot) : 'none'
  const draftKey = decisionCardDraftKey(
    botKey,
    asked.uid,
    asked.questionId ?? liveItem?.question?.eventId ?? null
  )
  const { draft } = useDecisionCardDraft(draftKey)

  const state = deriveDecisionCardState({
    asked,
    liveItem,
    events: liveSnapshot.events,
    submitting: draft.submitting
  })

  const pulse = useDecisionCardPulseTarget(host?.sessionId ?? null)
  const isPulsing = isDecisionCardPulsing(pulse, asked.uid, state.questionId)
  const [readerOpen, setReaderOpen] = useState(false)
  const [expandedQuestionKey, setExpandedQuestionKey] = useState<string | null>(null)
  const [archivePlanQuestionKey, setArchivePlanQuestionKey] = useState<string | null>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focusedWithin, setFocusedWithin] = useState(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const questionStateKey = state.questionId ?? asked.uid
  const bodyExpanded = expandedQuestionKey === questionStateKey
  const archivePlanOpen = archivePlanQuestionKey === questionStateKey
  const isActionable = state.status === 'active' || state.status === 'submitting'

  useEffect(() => {
    if (!isActionable && !draft.submitting && draft !== EMPTY_DECISION_CARD_DRAFT) {
      clearDecisionCardDraft(draftKey)
    }
  }, [draft, draftKey, isActionable])

  useLayoutEffect(() => {
    const node = bodyRef.current
    if (!isActionable || !node) {
      setOverflowing(false)
      return
    }
    const measure = (): void => {
      setOverflowing(node.scrollHeight > COLLAPSE_THRESHOLD_PX)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [isActionable, state.bodyMarkdown, state.images.length])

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
  const sourceTooltip =
    state.sourceBadge === 'automation' && state.sourceTitle
      ? t(
          'components.native-chat.decisionCard.sourceAutomationNamed',
          'From automation: {{title}}',
          { title: state.sourceTitle }
        )
      : sourceLabel

  const readerDialog = (
    <NativeChatDecisionReaderDialog
      open={readerOpen}
      onOpenChange={setReaderOpen}
      bot={bot}
      itemBot={itemBot}
      itemUid={asked.uid}
      state={state}
      draftKey={draftKey}
      onSubmitted={onSubmitted}
    />
  )

  if (!isActionable) {
    return (
      <>
        <NativeChatDecisionArchivedCard
          asked={asked}
          state={state}
          badgeLabel={badgeLabel}
          headingTitle={headingTitle}
          summaryText={summaryText}
          sourceLabel={sourceLabel}
          sourceTooltip={sourceTooltip}
          isPulsing={isPulsing}
          planOpen={archivePlanOpen}
          onTogglePlan={() =>
            setArchivePlanQuestionKey((curr) =>
              curr === questionStateKey ? null : questionStateKey
            )
          }
          onOpenReader={() => setReaderOpen(true)}
        />
        {readerDialog}
      </>
    )
  }

  return (
    <>
      <div
        role="group"
        aria-label={`${badgeLabel}: ${headingTitle}`}
        data-bot-needs-you=""
        data-bot-needs-you-state="waiting"
        data-decision-card-uid={asked.uid}
        data-decision-card-question-id={state.questionId ?? ''}
        data-decision-card-status={state.status}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocusCapture={() => setFocusedWithin(true)}
        onBlurCapture={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return
          }
          setFocusedWithin(false)
        }}
        className={cn(
          '@container/card w-full max-w-(--chat-content-max-width) rounded-xl border border-agent-question/35 bg-card text-sm text-card-foreground shadow-xs',
          isPulsing && 'native-chat-decision-card-pulse'
        )}
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-3.5 py-2.5">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
          <span className="inline-flex shrink-0 items-center rounded-md bg-agent-question/12 px-1.5 py-0.5 text-2xs font-medium text-agent-question-text">
            {badgeLabel}
          </span>
          <span
            title={headingTitle}
            className="min-w-0 flex-1 truncate text-xs font-medium text-chat-foreground-strong"
          >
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
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                aria-label={t(
                  'components.native-chat.decisionCard.openReaderTooltip',
                  'Open wide reader and decision view'
                )}
                onClick={() => setReaderOpen(true)}
                className="shrink-0"
              >
                <Maximize2 className="size-3.5 shrink-0" aria-hidden />
                <span className="@max-[420px]/card:hidden">
                  {t('components.native-chat.decisionCard.openReader', 'Expand view')}
                </span>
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

        {state.bodyMarkdown.trim() || state.images.length > 0 ? (
          <div className="px-3.5 pt-3">
            <div
              ref={bodyRef}
              className={cn(
                'relative',
                overflowing && !bodyExpanded && 'max-h-[240px] overflow-hidden'
              )}
            >
              {state.bodyMarkdown.trim() ? (
                <BotItemMarkdown
                  text={state.bodyMarkdown}
                  className="text-sm text-chat-foreground"
                />
              ) : null}
              {state.images.length > 0 ? (
                <BotItemCommentImages images={state.images} inChat />
              ) : null}
              {overflowing && !bodyExpanded ? (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-linear-to-t from-card via-card/85 to-transparent"
                />
              ) : null}
            </div>
            {overflowing ? (
              <div className="mt-2 flex justify-center">
                <Button
                  type="button"
                  variant="outline"
                  size="pill"
                  onClick={() =>
                    setExpandedQuestionKey((curr) =>
                      curr === questionStateKey ? null : questionStateKey
                    )
                  }
                >
                  {bodyExpanded ? (
                    <>
                      <span>
                        {t('components.native-chat.decisionCard.collapseBody', 'Collapse details')}
                      </span>
                      <ChevronUp className="size-3.5" aria-hidden />
                    </>
                  ) : (
                    <>
                      <span>
                        {t('components.native-chat.decisionCard.expandBody', 'Show full details')}
                      </span>
                      <ChevronDown className="size-3.5" aria-hidden />
                    </>
                  )}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="p-3.5">
          <NativeChatDecisionActionForm
            bot={itemBot}
            itemUid={asked.uid}
            questionId={state.questionId}
            decisions={state.decisions}
            draftKey={draftKey}
            keyboardShortcutActive={(hovered || focusedWithin) && !readerOpen}
            cardFocused={focusedWithin}
            onSubmitted={onSubmitted}
          />
        </div>
      </div>
      {readerDialog}
    </>
  )
}
