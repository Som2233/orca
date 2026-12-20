import { useState } from 'react'
import { Activity, CheckCircle2, Play, Trash2, XCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineEntry } from '../../../../shared/pipeline-library/pipeline-library-types'
import { pipelineScopeShortLabel } from './pipeline-scope-labels'

export type PipelineLibraryListProps = {
  active: readonly PipelineEntry[]
  disabled: readonly PipelineEntry[]
  pendingSlugs: ReadonlySet<string>
  onToggleEnabled: (slug: string, enabled: boolean) => Promise<void>
  onRequestLaunch: (pipeline: PipelineEntry) => void
  onDeletePipeline: (slug: string) => Promise<void>
}

export function PipelineLibraryList({
  active,
  disabled,
  pendingSlugs,
  onToggleEnabled,
  onRequestLaunch,
  onDeletePipeline
}: PipelineLibraryListProps): React.JSX.Element {
  const t = useTranslate()
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null)
  const entries = [...active, ...disabled]

  if (entries.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-6 py-12 text-center">
        <p className="text-sm font-medium text-foreground">
          {t('pipelineLibrary.library.emptyTitle', 'No published pipelines yet')}
        </p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {t(
            'pipelineLibrary.library.emptyDescription',
            'Approve a draft from Pending Review to publish it here. Disabled pipelines stay saved on disk with 0 context tokens.'
          )}
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {entries.map((entry) => {
        const isActive = entry.state === 'active'
        const isPending = pendingSlugs.has(entry.slug)
        const confirmingDelete = confirmDeleteSlug === entry.slug

        return (
          <article
            key={entry.slug}
            data-pipeline-slug={entry.slug}
            data-pipeline-state={entry.state}
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 transition-colors"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h3 className="truncate text-sm font-medium text-foreground">{entry.name}</h3>
                  <Badge variant={isActive ? 'compactOutline' : 'compactMuted'}>
                    {pipelineScopeShortLabel(entry.scope, t)}
                  </Badge>
                  <Badge variant="compactSubtle">
                    {t('pipelineLibrary.library.slotCount', '{{count}} slots', {
                      count: entry.slots.length
                    })}
                  </Badge>
                  <Badge variant={isActive ? 'compactOutline' : 'compactMuted'}>
                    {isActive
                      ? t('pipelineLibrary.library.activeTokens', '~{{count}} tok', {
                          count: entry.estimatedIndexTokens
                        })
                      : t('pipelineLibrary.library.disabledZeroTokens', '0 tok · disabled')}
                  </Badge>
                </div>
                {entry.description ? (
                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                    {entry.description}
                  </p>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={isActive}
                  disabled={isPending}
                  pending={isPending ? 'saving' : undefined}
                  aria-label={t('pipelineLibrary.library.toggleAria', 'Toggle {{name}}', {
                    name: entry.name
                  })}
                  onCheckedChange={(checked) => void onToggleEnabled(entry.slug, checked)}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
              <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  {entry.lastStatus === 'succeeded' ? (
                    <CheckCircle2 className="size-3 text-status-success" />
                  ) : entry.lastStatus === 'failed' ? (
                    <XCircle className="size-3 text-destructive" />
                  ) : (
                    <Activity className="size-3" />
                  )}
                  {t('pipelineLibrary.library.usageCount', 'Runs: {{count}}', {
                    count: entry.usageCount
                  })}
                </span>
                {entry.slots.length > 0 ? (
                  <span className="truncate font-mono">
                    {entry.slots.map((slot) => `[${slot.name}]`).join(' ')}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                {confirmingDelete ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive"
                      disabled={isPending}
                      onClick={() => {
                        setConfirmDeleteSlug(null)
                        void onDeletePipeline(entry.slug)
                      }}
                    >
                      {t('pipelineLibrary.library.confirmDelete', 'Delete')}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => setConfirmDeleteSlug(null)}
                    >
                      {t('pipelineLibrary.review.cancelDiscard', 'Cancel')}
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isPending}
                    aria-label={t('pipelineLibrary.library.deleteAria', 'Delete {{name}}', {
                      name: entry.name
                    })}
                    onClick={() => setConfirmDeleteSlug(entry.slug)}
                  >
                    <Trash2 className="size-3 text-muted-foreground" />
                  </Button>
                )}

                <Button
                  type="button"
                  size="xs"
                  variant={isActive ? 'default' : 'secondary'}
                  disabled={isPending}
                  onClick={() => onRequestLaunch(entry)}
                >
                  <Play className="size-3" />
                  {t('pipelineLibrary.library.launch', 'Launch')}
                </Button>
              </div>
            </div>
          </article>
        )
      })}
    </div>
  )
}
