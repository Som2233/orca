import { useEffect } from 'react'
import { Layers, Plus, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { isProjectKanbanEnabled } from '../../../../shared/settings/project-kanban-setting'
import type { PipelineLibraryClient } from '@/runtime/pipeline-library/pipeline-library-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PipelineEntry } from '../../../../shared/pipeline-library/pipeline-library-types'
import type { PipelineLaunchPayload } from './pipeline-composer-bridge'
import { PipelineReviewDesk } from './PipelineReviewDesk'
import { PipelineLibraryList } from './PipelineLibraryList'
import { PipelineLaunchDialog } from './PipelineLaunchDialog'
import { usePipelineLibraryDrawerState } from './use-pipeline-library-drawer-state'

export type PipelineLibraryDrawerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTab?: 'review' | 'library'
  /** Explicit host runtime target supplied by the caller (e.g. SkillsPage or a popout window). */
  runtimeTarget?: RuntimeClientTarget | null
  /** Optional override for inserting a rendered launch prompt into a host composer (must not auto-send). */
  onFillComposer?: (prompt: string, pipeline: PipelineEntry) => void
  /** Optional unified callback for both 'insert' and 'dispatch' launch actions. */
  onLaunch?: (payload: PipelineLaunchPayload) => void | Promise<void>
  /** Optional callback invoked when active/disabled library state changes on disk. */
  onChanged?: () => void
  /** Injectable client for deterministic tests or custom hosts. */
  client?: PipelineLibraryClient
}

export function PipelineLibraryDrawer({
  open,
  onOpenChange,
  initialTab,
  runtimeTarget,
  onFillComposer,
  onLaunch,
  onChanged,
  client: injectedClient
}: PipelineLibraryDrawerProps): React.JSX.Element | null {
  const t = useTranslate()
  const projectKanbanEnabled = useAppStoreKey('settings', (settings) =>
    isProjectKanbanEnabled(settings)
  )
  const effectiveOpen = open && projectKanbanEnabled

  useEffect(() => {
    let wasEnabled = isProjectKanbanEnabled(useAppStore.getState().settings)
    return subscribeAppStoreKeys(['settings'], () => {
      const enabled = isProjectKanbanEnabled(useAppStore.getState().settings)
      if (wasEnabled && !enabled) {
        onOpenChange(false)
      }
      wasEnabled = enabled
    })
  }, [onOpenChange])

  const state = usePipelineLibraryDrawerState({
    open: effectiveOpen,
    initialTab,
    runtimeTarget,
    onOpenChange,
    onFillComposer,
    onLaunch,
    onChanged,
    injectedClient
  })

  if (!projectKanbanEnabled) {
    return null
  }

  return (
    <>
      <Sheet open={effectiveOpen} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-[680px]"
          data-pipeline-library-drawer="true"
        >
          <div className="flex h-full min-h-0 flex-col">
            <div className="border-b border-border pr-8">
              <SheetHeader>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Layers className="size-4 text-muted-foreground" />
                    <SheetTitle>{t('pipelineLibrary.drawer.title', 'Pipeline Library')}</SheetTitle>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={state.busyAction || !state.client}
                      onClick={() => void state.handleCreateQuickDraft()}
                    >
                      <Plus className="size-3.5" />
                      {t('pipelineLibrary.drawer.newDraft', 'New draft')}
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={state.loading || !state.client}
                      aria-label={t('pipelineLibrary.drawer.refresh', 'Refresh pipelines')}
                      onClick={() => void state.refresh()}
                    >
                      <RefreshCw className={state.loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
                    </Button>
                  </div>
                </div>
                <SheetDescription>
                  {t(
                    'pipelineLibrary.drawer.description',
                    'Review staged SOP drafts, calibrate parameter slots, and launch published pipelines.'
                  )}
                </SheetDescription>

                <div
                  data-pipeline-token-budget="true"
                  className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-2xs"
                >
                  <div className="flex items-center gap-1.5 text-foreground">
                    <ShieldCheck className="size-3.5 text-muted-foreground" />
                    <span>
                      {t(
                        'pipelineLibrary.budget.activeSummary',
                        'Active: {{activeCount}} · Index budget: ~{{tokens}} tokens',
                        {
                          activeCount: state.data.counts.active,
                          tokens: state.data.tokenBudget.activeEstimatedIndexTokens
                        }
                      )}
                    </span>
                  </div>
                  <Badge variant="compactMuted">
                    {t(
                      'pipelineLibrary.budget.isolatedZeroTokens',
                      'Drafts ({{staging}}) & disabled ({{disabled}}): 0 tokens',
                      {
                        staging: state.data.counts.staging,
                        disabled: state.data.counts.disabled
                      }
                    )}
                  </Badge>
                </div>
              </SheetHeader>
            </div>

            <Tabs
              value={state.tab}
              onValueChange={(value) => {
                if (value === 'review' || value === 'library') {
                  state.setTab(value)
                }
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-2.5">
                <TabsList size="sm">
                  <TabsTrigger value="review">
                    {t('pipelineLibrary.tabs.pendingReview', 'Pending Review ({{count}})', {
                      count: state.data.counts.staging
                    })}
                  </TabsTrigger>
                  <TabsTrigger value="library">
                    {t('pipelineLibrary.tabs.library', 'Library ({{count}})', {
                      count: state.data.counts.active + state.data.counts.disabled
                    })}
                  </TabsTrigger>
                </TabsList>

                <div className="relative min-w-[180px] flex-1 sm:max-w-[240px]">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    density="compact"
                    inset="leadingIcon"
                    value={state.searchQuery}
                    onChange={(event) => state.setSearchQuery(event.target.value)}
                    placeholder={t('pipelineLibrary.search.placeholder', 'Search pipelines…')}
                    aria-label={t('pipelineLibrary.search.ariaLabel', 'Search pipelines')}
                  />
                </div>
              </div>

              {state.errorMessage ? (
                <div
                  role="alert"
                  className="mx-5 mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {state.errorMessage}
                </div>
              ) : null}

              <TabsContent value="review" className="min-h-0 flex-1">
                <div className="scrollbar-sleek flex h-full min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
                  {state.filteredStaging.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-6 py-12 text-center">
                      <p className="text-sm font-medium text-foreground">
                        {t('pipelineLibrary.review.emptyTitle', 'No drafts awaiting review')}
                      </p>
                      <p className="max-w-sm text-xs text-muted-foreground">
                        {t(
                          'pipelineLibrary.review.emptyDescription',
                          'Staged drafts are stored outside active skill discovery and consume 0 context tokens until approved.'
                        )}
                      </p>
                    </div>
                  ) : (
                    <>
                      {state.filteredStaging.length > 1 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {state.filteredStaging.map((draft) => (
                            <Button
                              key={draft.slug}
                              type="button"
                              size="xs"
                              variant={
                                state.selectedDraft?.slug === draft.slug ? 'secondary' : 'outline'
                              }
                              onClick={() => state.setSelectedDraftSlug(draft.slug)}
                            >
                              {draft.name}
                            </Button>
                          ))}
                        </div>
                      ) : null}

                      {state.selectedDraft ? (
                        <PipelineReviewDesk
                          key={`${state.selectedDraft.slug}:${state.selectedDraft.updatedAt}`}
                          draft={state.selectedDraft}
                          busy={state.busyAction}
                          cachedState={state.draftEditsBySlug[state.selectedDraft.slug] ?? null}
                          onCacheChange={state.setCachedDraftEdit}
                          onSaveDraft={state.handleSaveDraft}
                          onApproveDraft={state.handleApproveDraft}
                          onDiscardDraft={state.handleDiscardDraft}
                        />
                      ) : null}
                    </>
                  )}
                </div>
              </TabsContent>

              <TabsContent value="library" className="min-h-0 flex-1">
                <div className="scrollbar-sleek h-full min-h-0 overflow-y-auto px-5 py-4">
                  <PipelineLibraryList
                    active={state.filteredActive}
                    disabled={state.filteredDisabled}
                    pendingSlugs={state.pendingSlugs}
                    onToggleEnabled={state.handleToggleEnabled}
                    onRequestLaunch={(pipeline) => state.setLaunchTarget(pipeline)}
                    onDeletePipeline={state.handleDeletePipeline}
                  />
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </SheetContent>
      </Sheet>

      <PipelineLaunchDialog
        key={
          state.launchTarget
            ? `${state.launchTarget.slug}:${state.launchTarget.updatedAt}`
            : 'closed'
        }
        pipeline={state.launchTarget}
        open={effectiveOpen && state.launchTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            state.setLaunchTarget(null)
          }
        }}
        onSubmit={state.handleLaunchSubmit}
      />
    </>
  )
}
