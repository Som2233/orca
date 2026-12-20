import React from 'react'
import { ChevronDown, ChevronRight, FileText, Folder, GitBranch, Inbox, Timer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  PROJECT_KANBAN_COLUMN_IDS,
  type ProjectKanbanBot,
  type ProjectKanbanCard as ProjectKanbanCardData,
  type ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'
import type { ProjectKanbanSwimlane as ProjectKanbanSwimlaneData } from '../../../../shared/project-kanban/project-kanban-projection'
import { ProjectKanbanCard } from './ProjectKanbanCard'

export const ProjectKanbanSwimlane = React.memo(function ProjectKanbanSwimlane({
  lane,
  collapsed,
  onToggleCollapse,
  projectsById,
  botsById,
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
  lane: ProjectKanbanSwimlaneData
  collapsed: boolean
  onToggleCollapse: (laneId: string) => void
  projectsById: ReadonlyMap<string, ProjectKanbanProject>
  botsById: ReadonlyMap<string, ProjectKanbanBot>
  selectedCardUid: string | null
  submittingCardUids: ReadonlySet<string>
  now: number
  onSelectCard: (card: ProjectKanbanCardData) => void
  onOpenProjectMd: (project: ProjectKanbanProject) => void
  onOpenChat: (card: ProjectKanbanCardData) => void
  onSnooze: (card: ProjectKanbanCardData, durationMs: number) => void
  onHideCard: (uid: string) => void
  onInlineAnswer: (card: ProjectKanbanCardData, answerText: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const Chevron = collapsed ? ChevronRight : ChevronDown
  const isProjectLane = lane.kind === 'project' && lane.project !== null

  return (
    <section
      data-kanban-swimlane={lane.id}
      data-kanban-swimlane-kind={lane.kind}
      className="border-b border-border"
    >
      <div className="flex items-center justify-between gap-3 bg-muted/25 px-(--rail-page-gutter) py-2">
        <button
          type="button"
          onClick={() => onToggleCollapse(lane.id)}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
        >
          <Chevron className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {lane.kind === 'bot' && lane.bot ? (
            <BotAvatar
              bot={lane.bot}
              interactive={false}
              showMotionBadge={false}
              className="size-5 shrink-0 rounded-md text-3xs"
            />
          ) : lane.kind === 'independent' ? (
            <Inbox className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          ) : lane.project ? (
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: lane.project.badgeColor }}
            />
          ) : null}

          <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">
            {lane.kind === 'independent'
              ? t('projectKanban.independentLane', 'Independent Short-Term Tasks')
              : lane.title}
          </span>

          {isProjectLane && lane.project ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-background px-1.5 py-px text-3xs font-medium text-muted-foreground">
              {lane.project.kind === 'git' ? (
                <>
                  <GitBranch className="size-2.5" aria-hidden />
                  <span>{t('projectKanban.kind.git', 'Git')}</span>
                </>
              ) : (
                <>
                  <Folder className="size-2.5" aria-hidden />
                  <span>{t('projectKanban.kind.folder', 'Folder')}</span>
                </>
              )}
            </span>
          ) : null}

          {lane.kind === 'bot' && lane.project ? (
            <span className="hidden shrink-0 rounded-full bg-muted px-1.5 py-px text-3xs text-muted-foreground sm:inline-flex">
              {lane.project.name}
            </span>
          ) : null}

          <span className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-3xs font-medium tabular-nums text-muted-foreground">
            {lane.totalCount}
          </span>

          {lane.needsYouCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--primary)_14%,var(--background))] px-1.5 py-px text-3xs font-semibold tabular-nums text-primary">
              {t('projectKanban.lane.needsYouBadge', '{{count}} needs you', {
                count: lane.needsYouCount
              })}
            </span>
          ) : null}

          {isProjectLane && lane.project && lane.project.activeAutomationCount > 0 ? (
            <span className="hidden shrink-0 items-center gap-1 text-3xs tabular-nums text-muted-foreground md:inline-flex">
              <Timer className="size-3" aria-hidden />
              <span>{lane.project.activeAutomationCount}</span>
            </span>
          ) : null}
        </button>

        {isProjectLane && lane.project ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            className="shrink-0"
            onClick={() => onOpenProjectMd(lane.project!)}
          >
            <FileText className="size-3" aria-hidden />
            <span>{t('projectKanban.projectMdLabel', 'PROJECT.md')}</span>
            {lane.project.hasProjectMd ? (
              <span aria-hidden className="size-1.5 rounded-full bg-foreground/60" />
            ) : null}
          </Button>
        ) : null}
      </div>

      {!collapsed ? (
        <div className="grid grid-cols-1 divide-y divide-border md:grid-cols-4 md:divide-x md:divide-y-0">
          {PROJECT_KANBAN_COLUMN_IDS.map((columnId) => {
            const cards = lane.columns[columnId]
            const isNeedsYouCol = columnId === 'needs_you'
            return (
              <div
                key={columnId}
                data-kanban-lane-col={`${lane.id}:${columnId}`}
                className={cn(
                  'flex min-h-22 flex-col gap-2 p-2.5',
                  isNeedsYouCol && 'bg-[color-mix(in_srgb,var(--primary)_2.5%,var(--background))]'
                )}
              >
                {cards.length > 0 ? (
                  cards.map((card) => {
                    const ownerBot = botsById.get(card.ownerBotId) ?? null
                    const collaboratorBots = card.collaboratorBotIds
                      .map((id) => botsById.get(id))
                      .filter((bot): bot is ProjectKanbanBot => Boolean(bot))
                    const cardProject = card.effectiveProjectId
                      ? (projectsById.get(card.effectiveProjectId) ?? null)
                      : null
                    return (
                      <ProjectKanbanCard
                        key={card.uid}
                        card={card}
                        project={cardProject}
                        ownerBot={ownerBot}
                        collaboratorBots={collaboratorBots}
                        hideProjectTag={lane.kind === 'project'}
                        selected={selectedCardUid === card.uid}
                        submitting={submittingCardUids.has(card.uid)}
                        now={now}
                        onSelect={onSelectCard}
                        onOpenChat={onOpenChat}
                        onSnooze={onSnooze}
                        onHide={onHideCard}
                        onInlineAnswer={onInlineAnswer}
                      />
                    )
                  })
                ) : (
                  <div className="flex flex-1 items-center justify-center rounded-md border border-dashed border-border/50 py-3 text-3xs text-muted-foreground/50">
                    {t('projectKanban.column.emptyDash', '—')}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
})
