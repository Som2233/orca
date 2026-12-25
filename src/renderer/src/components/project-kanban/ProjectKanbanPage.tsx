import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, ExternalLink, Eye, Loader2, Plus, Search, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  RailPage,
  RailPageBody,
  RailPageNotice,
  RailPageScroll
} from '@/components/rail-page/RailPage'
import {
  RAIL_PAGE_HIDE_NARROW,
  RailPageHeader,
  RailPagePrimaryButton,
  RailPageRefreshButton,
  RailPageSecondaryButton
} from '@/components/rail-page/RailPageHeader'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import { RailPageToolbar, RailPageViews } from '@/components/rail-page/RailPageToolbar'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { isProjectKanbanEnabled } from '../../../../shared/settings/project-kanban-setting'
import { useBots } from '@/lib/bot-catalog'
import { openBotSession } from '@/components/bots/bot-session-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { botItemChatTarget } from '@/components/bots/items/bot-item-chat-target'
import { buildKanbanSwimlanes } from '../../../../shared/project-kanban/project-kanban-projection'
import type {
  ProjectKanbanCard,
  ProjectKanbanGroupMode,
  ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'
import { CreateUniversalProjectDialog } from './CreateUniversalProjectDialog'
import { ProjectKanbanBoard } from './ProjectKanbanBoard'
import {
  ProjectKanbanInspectorDrawer,
  type ProjectKanbanInspectorTarget
} from './ProjectKanbanInspectorDrawer'
import { useProjectKanbanOverview } from './use-project-kanban-overview'

export function ProjectKanbanPage({
  isPopout = false,
  pipelinesSlot
}: {
  isPopout?: boolean
  /** Extensible slot hook for Lego 2 Pipelines drawer trigger. */
  pipelinesSlot?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const listedBots = useBots()
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [groupBy, setGroupBy] = useState<ProjectKanbanGroupMode>('project')
  const [searchQuery, setSearchQuery] = useState('')
  const [includeArchivedDone, setIncludeArchivedDone] = useState(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [inspector, setInspector] = useState<ProjectKanbanInspectorTarget | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const {
    overview,
    loading,
    refreshing,
    error,
    hiddenCardUids,
    submittingCardUids,
    refresh,
    hideCard,
    restoreHiddenCards,
    answerNeedsYouInline,
    snoozeCard
  } = useProjectKanbanOverview(includeArchivedDone)

  useEffect(
    () =>
      installWindowVisibilityInterval({
        run: () => setNow(Date.now()),
        intervalMs: 30_000,
        slowWhileUnfocused: true
      }),
    []
  )

  // Escape closes inspector first, or returns to previous chat/workspace when in main window.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || createDialogOpen) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      if (inspector) {
        event.preventDefault()
        setInspector(null)
        return
      }
      if (!isPopout) {
        event.preventDefault()
        appStoreActions.closeKanbanPage()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [inspector, createDialogOpen, isPopout])

  const projectsById = useMemo(
    () => new Map((overview?.projects ?? []).map((project) => [project.id, project])),
    [overview]
  )
  const botsById = useMemo(
    () => new Map((overview?.bots ?? []).map((bot) => [bot.id, bot])),
    [overview]
  )
  const cardsByUid = useMemo(
    () => new Map((overview?.cards ?? []).map((card) => [card.uid, card])),
    [overview]
  )

  const projection = useMemo(
    () =>
      buildKanbanSwimlanes(overview ?? { projects: [], bots: [], cards: [] }, {
        groupBy,
        searchQuery,
        hiddenCardUids
      }),
    [overview, groupBy, searchQuery, hiddenCardUids]
  )

  const handleOpenChat = useCallback(
    (card: ProjectKanbanCard): void => {
      const botMeta = botsById.get(card.ownerBotId)
      const target = botItemChatTarget({ chatSessionId: botMeta?.chatSessionId ?? null }, card.item)
      if (isPopout) {
        void window.api?.projectKanban?.revealBotChat({
          botId: card.ownerBotId,
          sessionId: target.sessionId
        })
        return
      }
      const listed = listedBots.find((entry) => entry.id === card.ownerBotId)
      if (listed && target.sessionId) {
        appStoreActions.closeKanbanPage()
        openBotSession(listed, target.sessionId)
        return
      }
      toast.info(t('projectKanban.openChatUnavailable', 'Chat session is not open on this host.'))
    },
    [botsById, isPopout, listedBots, t]
  )

  const handlePopOut = useCallback((): void => {
    if (!isProjectKanbanEnabled(useAppStore.getState().settings)) {
      return
    }
    void window.api?.projectKanban?.openPopout().catch((err: unknown) => {
      toast.error(
        err instanceof Error
          ? err.message
          : t('projectKanban.errors.popOutFailed', 'Failed to open pop-out window.')
      )
    })
  }, [t])

  const handleSelectCard = useCallback((card: ProjectKanbanCard): void => {
    setInspector({ kind: 'card', cardUid: card.uid })
  }, [])

  const handleOpenProjectMd = useCallback((project: ProjectKanbanProject): void => {
    setInspector({ kind: 'project', projectId: project.id })
  }, [])

  const totalVisibleCards = projection.visibleCardCount
  const archivedDoneCount = overview?.summary.archivedDoneCount ?? 0

  return (
    <RailPage as="main" data-project-kanban-page="">
      <RailPageHeader
        title={t('projectKanban.pageTitle', 'Project Board')}
        count={overview ? totalVisibleCards : null}
        close={
          isPopout
            ? undefined
            : {
                label: t('projectKanban.close', 'Close Project Board'),
                tooltip: t('projectKanban.closeTooltip', 'Return to previous view (Esc)'),
                onClose: () => appStoreActions.closeKanbanPage()
              }
        }
        meta={
          overview
            ? t('projectKanban.headerMeta', '{{projects}} projects · {{bots}} bots', {
                projects: overview.projects.length,
                bots: overview.bots.length
              })
            : null
        }
        actions={
          <>
            <RailPageRefreshButton
              label={t('projectKanban.refresh', 'Refresh board')}
              busy={refreshing}
              onRefresh={() => void refresh()}
            />
            {pipelinesSlot ?? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="toolbar"
                    data-kanban-pipelines-slot=""
                    disabled
                    aria-label={t('projectKanban.pipelines', 'Pipelines')}
                  >
                    <Workflow className="size-3.5" aria-hidden />
                    <span className={RAIL_PAGE_HIDE_NARROW}>
                      {t('projectKanban.pipelines', 'Pipelines')}
                    </span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {t('projectKanban.pipelinesSoon', 'Multi-stage pipelines drawer slot')}
                </TooltipContent>
              </Tooltip>
            )}
            {!isPopout ? (
              <RailPageSecondaryButton
                icon={<ExternalLink className="size-3.5" aria-hidden />}
                label={t('projectKanban.popOut', 'Pop Out Window')}
                aria-label={t('projectKanban.popOut', 'Pop Out Window')}
                onClick={handlePopOut}
              />
            ) : null}
            <RailPagePrimaryButton
              icon={<Plus className="size-3.5" aria-hidden />}
              label={t('projectKanban.newProject', 'New Project')}
              aria-label={t('projectKanban.newProject', 'New Project')}
              onClick={() => setCreateDialogOpen(true)}
            />
          </>
        }
      />

      <RailPageToolbar
        start={
          <RailPageViews<ProjectKanbanGroupMode>
            label={t('projectKanban.groupByLabel', 'Group swimlanes')}
            value={groupBy}
            onValueChange={setGroupBy}
            items={[
              {
                value: 'project',
                label: t('projectKanban.groupBy.project', 'By Project'),
                count: overview ? overview.projects.length : null
              },
              {
                value: 'bot',
                label: t('projectKanban.groupBy.bot', 'By Bot'),
                count: overview ? overview.bots.length : null
              }
            ]}
          />
        }
        end={
          <>
            {hiddenCardUids.size > 0 ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="toolbar"
                onClick={restoreHiddenCards}
              >
                <Eye className="size-3.5" aria-hidden />
                <span>
                  {t('projectKanban.restoreHidden', 'Show {{count}} hidden', {
                    count: hiddenCardUids.size
                  })}
                </span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant={includeArchivedDone ? 'secondary' : 'outline'}
              size="toolbar"
              aria-pressed={includeArchivedDone}
              onClick={() => setIncludeArchivedDone((value) => !value)}
              data-kanban-archived-toggle=""
            >
              <Archive className="size-3.5" aria-hidden />
              <span className={RAIL_PAGE_HIDE_NARROW}>
                {t('projectKanban.showArchived', 'Show >24h Archived')}
              </span>
              {archivedDoneCount > 0 ? (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-3xs font-semibold tabular-nums text-foreground">
                  {archivedDoneCount}
                </span>
              ) : null}
            </Button>
            <RailPageSearch
              inputRef={searchInputRef}
              hasValue={searchQuery.length > 0}
              className="w-52"
            >
              <Search
                className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                aria-hidden
              />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('projectKanban.searchPlaceholder', 'Filter items, projects, bots…')}
                aria-label={t('projectKanban.searchAria', 'Filter project board')}
                className="h-7 w-full rounded-md border border-border bg-input/40 pl-8 pr-6 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </RailPageSearch>
          </>
        }
      />

      {error ? (
        <RailPageNotice>
          <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <span>{error}</span>
            <Button type="button" size="xs" variant="outline" onClick={() => void refresh()}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        </RailPageNotice>
      ) : null}

      <RailPageBody className="flex-row overflow-hidden">
        <RailPageScroll className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
          {loading && !overview ? (
            <div className="flex flex-1 items-center justify-center gap-2 py-20 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              <span>{t('projectKanban.loading', 'Loading project board…')}</span>
            </div>
          ) : (
            <ProjectKanbanBoard
              projection={projection}
              projectsById={projectsById}
              botsById={botsById}
              includeArchivedDone={includeArchivedDone}
              selectedCardUid={inspector?.kind === 'card' ? inspector.cardUid : null}
              submittingCardUids={submittingCardUids}
              now={now}
              onSelectCard={handleSelectCard}
              onOpenProjectMd={handleOpenProjectMd}
              onOpenChat={handleOpenChat}
              onSnooze={(card, durationMs) => void snoozeCard(card, durationMs)}
              onHideCard={hideCard}
              onInlineAnswer={(card, text) => void answerNeedsYouInline(card, text)}
            />
          )}
        </RailPageScroll>

        <ProjectKanbanInspectorDrawer
          target={inspector}
          cardsByUid={cardsByUid}
          projectsById={projectsById}
          bots={overview?.bots ?? []}
          botsById={botsById}
          submittingCardUids={submittingCardUids}
          onOpenChat={handleOpenChat}
          onOpenProjectMd={handleOpenProjectMd}
          onSnooze={(card, durationMs) => void snoozeCard(card, durationMs)}
          onInlineAnswer={answerNeedsYouInline}
          onProjectMdSaved={() => void refresh()}
          onClose={() => setInspector(null)}
        />
      </RailPageBody>

      {createDialogOpen ? (
        <CreateUniversalProjectDialog
          open={createDialogOpen}
          bots={overview?.bots ?? []}
          onOpenChange={setCreateDialogOpen}
          onCreated={() => void refresh()}
        />
      ) : null}
    </RailPage>
  )
}

export default ProjectKanbanPage
