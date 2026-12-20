import React, { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  PROJECT_KANBAN_COLUMN_IDS,
  type ProjectKanbanBot,
  type ProjectKanbanCard,
  type ProjectKanbanColumnId,
  type ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'
import type { ProjectKanbanBoardProjection } from '../../../../shared/project-kanban/project-kanban-projection'
import { ProjectKanbanSwimlane } from './ProjectKanbanSwimlane'

export function ProjectKanbanBoard({
  projection,
  projectsById,
  botsById,
  includeArchivedDone,
  selectedCardUid,
  submittingCardUids,
  now,
  onSelectCard,
  onOpenProjectMd,
  onOpenChat,
  onSnooze,
  onHideCard,
  onInlineAnswer
}: {
  projection: ProjectKanbanBoardProjection
  projectsById: ReadonlyMap<string, ProjectKanbanProject>
  botsById: ReadonlyMap<string, ProjectKanbanBot>
  includeArchivedDone: boolean
  selectedCardUid: string | null
  submittingCardUids: ReadonlySet<string>
  now: number
  onSelectCard: (card: ProjectKanbanCard) => void
  onOpenProjectMd: (project: ProjectKanbanProject) => void
  onOpenChat: (card: ProjectKanbanCard) => void
  onSnooze: (card: ProjectKanbanCard, durationMs: number) => void
  onHideCard: (uid: string) => void
  onInlineAnswer: (card: ProjectKanbanCard, answerText: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [collapsedLanes, setCollapsedLanes] = useState<Set<string>>(() => new Set())
  const [idleBotsExpanded, setIdleBotsExpanded] = useState(false)

  const toggleLane = (laneId: string): void => {
    setCollapsedLanes((prev) => {
      const next = new Set(prev)
      if (next.has(laneId)) {
        next.delete(laneId)
      } else {
        next.add(laneId)
      }
      return next
    })
  }

  const columnTitle = (id: ProjectKanbanColumnId): string => {
    switch (id) {
      case 'needs_you':
        return t('projectKanban.columns.needsYou', 'Needs You')
      case 'in_progress':
        return t('projectKanban.columns.inProgress', 'In Progress')
      case 'queued':
        return t('projectKanban.columns.queued', 'Queued')
      case 'recent_done':
        return includeArchivedDone
          ? t('projectKanban.columns.doneAll', 'Done (All)')
          : t('projectKanban.columns.recentDone', 'Recent Done (24h)')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Sticky 4-column header — Needs You sits on the far-left prime slot with no redundant top banner */}
      <div
        data-kanban-columns-header=""
        className="sticky top-0 z-10 hidden grid-cols-4 divide-x divide-border border-b border-border bg-background/95 backdrop-blur-xs md:grid"
      >
        {PROJECT_KANBAN_COLUMN_IDS.map((columnId) => {
          const isNeedsYou = columnId === 'needs_you'
          const count = projection.columnCounts[columnId]
          return (
            <div
              key={columnId}
              className={cn(
                'flex items-center justify-between gap-2 px-3 py-2',
                isNeedsYou && 'bg-[color-mix(in_srgb,var(--primary)_5%,var(--background))]'
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    isNeedsYou
                      ? 'bg-primary'
                      : columnId === 'in_progress'
                        ? 'bg-foreground/75'
                        : columnId === 'recent_done'
                          ? 'bg-muted-foreground/45'
                          : 'bg-muted-foreground/60'
                  )}
                />
                <span className="truncate text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {columnTitle(columnId)}
                </span>
              </div>
              <span
                className={cn(
                  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-3xs font-semibold tabular-nums',
                  isNeedsYou && count > 0
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground'
                )}
              >
                {count}
              </span>
            </div>
          )
        })}
      </div>

      {/* Collapsible horizontal swimlanes */}
      {projection.lanes.length > 0 ? (
        <div className="flex flex-col">
          {projection.lanes.map((lane) => (
            <ProjectKanbanSwimlane
              key={lane.id}
              lane={lane}
              collapsed={collapsedLanes.has(lane.id)}
              onToggleCollapse={toggleLane}
              projectsById={projectsById}
              botsById={botsById}
              selectedCardUid={selectedCardUid}
              submittingCardUids={submittingCardUids}
              now={now}
              onSelectCard={onSelectCard}
              onOpenProjectMd={onOpenProjectMd}
              onOpenChat={onOpenChat}
              onSnooze={onSnooze}
              onHideCard={onHideCard}
              onInlineAnswer={onInlineAnswer}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 py-16 text-center">
          <p className="text-sm font-medium text-foreground">
            {t('projectKanban.empty.title', 'No matching items on the board')}
          </p>
          <p className="max-w-sm text-xs text-muted-foreground">
            {t(
              'projectKanban.empty.description',
              'Items created by bots or assigned to projects appear here automatically.'
            )}
          </p>
        </div>
      )}

      {/* By Bot mode: compact summary pill for idle bots with 0 active cards */}
      {projection.idleBots.length > 0 ? (
        <div
          data-kanban-idle-bots=""
          className="border-t border-border bg-muted/20 px-(--rail-page-gutter) py-2.5"
        >
          <button
            type="button"
            onClick={() => setIdleBotsExpanded((value) => !value)}
            aria-expanded={idleBotsExpanded}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {idleBotsExpanded ? (
              <ChevronDown className="size-3" aria-hidden />
            ) : (
              <ChevronRight className="size-3" aria-hidden />
            )}
            <span>
              {t('projectKanban.idleBots.summary', '{{count}} idle bots hidden (0 active items)', {
                count: projection.idleBots.length
              })}
            </span>
          </button>
          {idleBotsExpanded ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {projection.idleBots.map((bot) => (
                <span
                  key={bot.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 text-2xs text-muted-foreground"
                >
                  <BotAvatar
                    bot={bot}
                    interactive={false}
                    showMotionBadge={false}
                    className="size-4 rounded-full text-3xs"
                  />
                  <span>{bot.name}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
