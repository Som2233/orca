import React from 'react'
import { Clock, Cpu, EyeOff, GitPullRequest, MessageSquare, Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ProjectKanbanBot,
  ProjectKanbanCard as ProjectKanbanCardData,
  ProjectKanbanDeliverable,
  ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'

const MAX_VISIBLE_COLLABORATORS = 3
const DEFAULT_SNOOZE_MS = 2 * 60 * 60 * 1000

export function formatCompactElapsed(sinceMs: number, nowMs: number, intlLocale?: string): string {
  const diffSec = Math.max(0, Math.floor((nowMs - sinceMs) / 1000))
  if (diffSec < 60) {
    return formatUiNarrowDuration(diffSec, 'second', intlLocale)
  }
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) {
    return formatUiNarrowDuration(diffMin, 'minute', intlLocale)
  }
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) {
    return formatUiNarrowDuration(diffHr, 'hour', intlLocale)
  }
  const diffDays = Math.floor(diffHr / 24)
  return formatUiNarrowDuration(diffDays, 'day', intlLocale)
}

function formatDeliverableLabel(deliverable: ProjectKanbanDeliverable, t: Translate): string {
  switch (deliverable.kind) {
    case 'pr':
      return t('projectKanban.card.deliverable.pr', '{{count}} PRs', {
        count: deliverable.count,
        defaultValue_one: '{{count}} PR'
      })
    case 'workers':
      return t('projectKanban.card.deliverable.workers', '{{count}} Workers', {
        count: deliverable.count,
        defaultValue_one: '{{count}} Worker'
      })
    case 'files':
      return t('projectKanban.card.deliverable.files', '{{count}} Files', {
        count: deliverable.count,
        defaultValue_one: '{{count}} File'
      })
  }
}

function DeliverablePill({
  deliverable,
  t
}: {
  deliverable: ProjectKanbanDeliverable
  t: Translate
}): React.JSX.Element {
  const Icon =
    deliverable.kind === 'pr' ? GitPullRequest : deliverable.kind === 'workers' ? Cpu : Paperclip
  return (
    <span
      data-kanban-deliverable={deliverable.kind}
      className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-3xs font-medium tabular-nums text-muted-foreground"
    >
      <Icon className="size-2.5 shrink-0" aria-hidden />
      <span>{formatDeliverableLabel(deliverable, t)}</span>
    </span>
  )
}

export const ProjectKanbanCard = React.memo(function ProjectKanbanCard({
  card,
  project,
  ownerBot,
  collaboratorBots,
  hideProjectTag,
  selected,
  submitting,
  now,
  onSelect,
  onOpenChat,
  onSnooze,
  onHide,
  onInlineAnswer
}: {
  card: ProjectKanbanCardData
  project: ProjectKanbanProject | null
  ownerBot: ProjectKanbanBot | null
  collaboratorBots: readonly ProjectKanbanBot[]
  /** True inside a project swimlane so the project dot-tag is omitted as redundant. */
  hideProjectTag: boolean
  selected: boolean
  submitting: boolean
  now: number
  onSelect: (card: ProjectKanbanCardData) => void
  onOpenChat: (card: ProjectKanbanCardData) => void
  onSnooze: (card: ProjectKanbanCardData, durationMs: number) => void
  onHide: (uid: string) => void
  onInlineAnswer: (card: ProjectKanbanCardData, answerText: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const isNeedsYou = card.column === 'needs_you'
  const decisions = card.item.question?.decisions ?? []
  const quickOptions = isNeedsYou && decisions.length === 1 ? decisions[0]!.replies.slice(0, 3) : []

  const visibleDeliverables = card.deliverables.filter(Boolean)
  const hasFooter = visibleDeliverables.length > 0 || quickOptions.length > 0

  const visibleCollaborators = collaboratorBots.slice(0, MAX_VISIBLE_COLLABORATORS)
  const overflowCount = Math.max(0, collaboratorBots.length - MAX_VISIBLE_COLLABORATORS)
  const elapsed = formatCompactElapsed(card.elapsedSinceAt, now, intlLocale)

  const segments = Array.from({ length: Math.max(1, card.progress.total) }, (_, index) => ({
    index,
    done: index < card.progress.completed
  }))

  return (
    <article
      data-kanban-card={card.uid}
      data-kanban-column={card.column}
      data-selected={selected ? 'true' : undefined}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(card)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(card)
        }
      }}
      className={cn(
        'group relative flex flex-col gap-2 rounded-lg border bg-card p-2.5 text-left shadow-xs outline-none transition-colors',
        'hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'border-foreground/40 ring-1 ring-ring/40' : 'border-border',
        isNeedsYou && 'border-primary/40 bg-[color-mix(in_srgb,var(--primary)_4%,var(--card))]',
        card.isArchivedDone && 'opacity-70'
      )}
    >
      {/* Layer 1: Status/Project dot-tag + tabular-nums elapsed time + hover quick actions */}
      <div className="flex min-h-4 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-3xs text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              isNeedsYou
                ? 'bg-primary'
                : card.column === 'in_progress'
                  ? 'bg-foreground/75'
                  : card.column === 'recent_done'
                    ? 'bg-muted-foreground/45'
                    : 'bg-muted-foreground/60'
            )}
          />
          <span className="font-mono tabular-nums">#{card.number}</span>
          {!hideProjectTag && project ? (
            <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-full bg-muted px-1.5 py-px text-3xs font-medium text-foreground/80">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: project.badgeColor }}
              />
              <span className="truncate">{project.name}</span>
            </span>
          ) : null}
          {card.isSnoozed ? (
            <span className="rounded-full bg-muted px-1.5 py-px text-3xs text-muted-foreground">
              {t('projectKanban.card.snoozed', 'Snoozed')}
            </span>
          ) : null}
          {card.isArchivedDone ? (
            <span className="rounded-full bg-muted px-1.5 py-px text-3xs text-muted-foreground">
              {t('projectKanban.card.archived', '>24h')}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <span className="text-3xs tabular-nums text-muted-foreground group-hover:hidden group-focus-within:hidden">
            {elapsed}
          </span>
          <div className="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex">
            {card.column !== 'recent_done' ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    disabled={submitting}
                    aria-label={t('projectKanban.card.snooze', 'Snooze 2 hours')}
                    onClick={(event) => {
                      event.stopPropagation()
                      onSnooze(card, DEFAULT_SNOOZE_MS)
                    }}
                  >
                    <Clock className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('projectKanban.card.snooze', 'Snooze 2 hours')}
                </TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={t('projectKanban.card.openChat', 'Open chat')}
                  onClick={(event) => {
                    event.stopPropagation()
                    onOpenChat(card)
                  }}
                >
                  <MessageSquare className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('projectKanban.card.openChat', 'Open chat')}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={t('projectKanban.card.hide', 'Hide from board')}
                  onClick={(event) => {
                    event.stopPropagation()
                    onHide(card.uid)
                  }}
                >
                  <EyeOff className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('projectKanban.card.hide', 'Hide from board')}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>

      {/* Layer 2: Crisp title (line-clamp-2) + 1-line progress or question summary */}
      <div className="flex flex-col gap-0.5">
        <div className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
          {card.title}
        </div>
        {card.summary ? (
          <p className="truncate text-xs leading-4 text-muted-foreground" title={card.summary}>
            {card.summary}
          </p>
        ) : null}
      </div>

      {/* Layer 3: Segmented milestone pill bar + Bot avatar stack */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div
          className="flex flex-1 items-center gap-1"
          aria-label={t('projectKanban.card.progressLabel', '{{completed}} of {{total}} stages', {
            completed: card.progress.completed,
            total: card.progress.total
          })}
        >
          <div className="flex flex-1 items-center gap-0.5">
            {segments.map((segment) => (
              <span
                key={segment.index}
                className={cn(
                  'h-1 flex-1 rounded-full transition-colors',
                  segment.done
                    ? isNeedsYou
                      ? 'bg-primary'
                      : 'bg-foreground/65'
                    : 'bg-muted-foreground/20'
                )}
              />
            ))}
          </div>
          <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
            {card.progress.completed}/{card.progress.total}
          </span>
        </div>

        <div className="flex shrink-0 items-center -space-x-1">
          {ownerBot ? (
            <BotAvatar
              bot={ownerBot}
              interactive={false}
              showMotionBadge={false}
              className="size-5 rounded-full border border-card text-3xs"
            />
          ) : null}
          {visibleCollaborators.map((bot) => (
            <BotAvatar
              key={bot.id}
              bot={bot}
              interactive={false}
              showMotionBadge={false}
              className="size-5 rounded-full border border-card text-3xs"
            />
          ))}
          {overflowCount > 0 ? (
            <span className="inline-flex size-5 items-center justify-center rounded-full border border-card bg-muted text-3xs font-medium tabular-nums text-muted-foreground">
              +{overflowCount}
            </span>
          ) : null}
        </div>
      </div>

      {/* Layer 4: Strict .filter(Boolean) zero-noise footer (only non-zero deliverables or inline options) */}
      {hasFooter ? (
        <div
          data-kanban-card-footer=""
          className="flex flex-col gap-1.5 border-t border-border/70 pt-2"
        >
          {visibleDeliverables.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {visibleDeliverables.map((deliverable) => (
                <DeliverablePill key={deliverable.kind} deliverable={deliverable} t={t} />
              ))}
            </div>
          ) : null}
          {quickOptions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {quickOptions.map((option) => (
                <Button
                  key={option.label}
                  type="button"
                  size="xs"
                  variant={option.recommended ? 'default' : 'outline'}
                  disabled={submitting}
                  className="max-w-full"
                  onClick={(event) => {
                    event.stopPropagation()
                    onInlineAnswer(card, option.label)
                  }}
                >
                  <span className="truncate">{option.label}</span>
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  )
})
