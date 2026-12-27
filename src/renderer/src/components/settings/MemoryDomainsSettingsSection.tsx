// Settings section for three-domain memory watermarks, observe/auto Dreamer mode, Run Dreamer Now, and 90-day 1-click Undo (SRC-37).
import { useCallback, useEffect, useState } from 'react'
import { History, Play, RefreshCw, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import type { DreamerMode } from '../../../../shared/memory/three-domain-memory-types'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { SettingsGroup, SettingsGroupHeader } from './section-layout/SettingsGroup'
import {
  listDomainHistoryClient,
  listMemoryDomainsClient,
  runDreamerNowClient,
  setDreamerModeClient,
  undoDomainHistoryClient,
  type DomainMemoryHistoryRowView,
  type MemoryDomainSummaryItem
} from './memory-domains-client'

export function MemoryDomainsSettingsSection(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [domains, setDomains] = useState<MemoryDomainSummaryItem[]>([])
  const [dreamerMode, setDreamerMode] = useState<DreamerMode>('auto')
  const [loading, setLoading] = useState(true)
  const [runningDreamer, setRunningDreamer] = useState(false)
  const [expandedScope, setExpandedScope] = useState<string | null>(null)
  const [historyRows, setHistoryRows] = useState<DomainMemoryHistoryRowView[]>([])
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [undoingId, setUndoingId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const response = await listMemoryDomainsClient()
      setDomains(response.domains)
      setDreamerMode(response.dreamerMode)
      setLoading(false)
    } catch {
      setDomains([])
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleModeChange = async (nextMode: DreamerMode): Promise<void> => {
    try {
      await setDreamerModeClient(nextMode)
      setDreamerMode(nextMode)
      toast.success(
        t('settings.memoryDomains.modeUpdated', 'Dreamer mode switched to {{mode}}.', {
          mode: nextMode
        })
      )
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('settings.memoryDomains.modeUpdateFailed', 'Failed to update Dreamer mode.')
      )
    }
  }

  const handleRunDreamerNow = async (): Promise<void> => {
    setRunningDreamer(true)
    try {
      const result = await runDreamerNowClient({ mode: dreamerMode, force: true })
      if (result.status === 'completed') {
        toast.success(
          t('settings.memoryDomains.dreamerCompleted', 'Dreamer batch {{batchId}} finished.', {
            batchId: result.batchId ?? ''
          })
        )
      } else {
        toast.message(
          t('settings.memoryDomains.dreamerSkipped', 'Dreamer skipped: {{reason}}', {
            reason: result.reason ?? result.status
          })
        )
      }
      await refresh()
      if (expandedScope) {
        const updated = await listDomainHistoryClient(expandedScope).catch(() => null)
        if (updated) {
          setHistoryRows(updated.rows)
        }
      }
      setRunningDreamer(false)
    } catch (error) {
      setRunningDreamer(false)
      toast.error(
        error instanceof Error
          ? error.message
          : t('settings.memoryDomains.dreamerFailed', 'Failed to run Dreamer.')
      )
    }
  }

  const handleToggleHistory = async (scope: string): Promise<void> => {
    if (expandedScope === scope) {
      setExpandedScope(null)
      setHistoryRows([])
      return
    }
    setExpandedScope(scope)
    setLoadingHistory(true)
    try {
      const response = await listDomainHistoryClient(scope)
      setHistoryRows(response.rows)
      setLoadingHistory(false)
    } catch {
      setHistoryRows([])
      setLoadingHistory(false)
    }
  }

  const handleUndo = async (scope: string, snapshotId: string): Promise<void> => {
    setUndoingId(snapshotId)
    try {
      await undoDomainHistoryClient(scope, snapshotId)
      toast.success(
        t('settings.memoryDomains.undoSuccess', 'Restored {{scope}} memory snapshot.', { scope })
      )
      const [refreshedHistory] = await Promise.all([
        listDomainHistoryClient(scope).catch(() => null),
        refresh()
      ])
      if (refreshedHistory) {
        setHistoryRows(refreshedHistory.rows)
      }
      setUndoingId(null)
    } catch (error) {
      setUndoingId(null)
      toast.error(
        error instanceof Error
          ? error.message
          : t('settings.memoryDomains.undoFailed', 'Could not undo memory snapshot.')
      )
    }
  }

  const undoneIds = new Set(
    historyRows.flatMap((row) =>
      row.kind === 'undo' && row.undoneSnapshotId ? [row.undoneSnapshotId] : []
    )
  )

  return (
    <div data-memory-domains-settings="" className="space-y-3">
      <SettingsGroupHeader
        title={t('settings.memoryDomains.title', 'Three-Domain Memory & Offline Dreamer')}
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant={dreamerMode === 'observe' ? 'secondary' : 'outline'}
              size="xs"
              onClick={() => void handleModeChange('observe')}
            >
              {t('settings.memoryDomains.modeObserve', 'Observe')}
            </Button>
            <Button
              type="button"
              variant={dreamerMode === 'auto' ? 'secondary' : 'outline'}
              size="xs"
              onClick={() => void handleModeChange('auto')}
            >
              {t('settings.memoryDomains.modeAuto', 'Auto')}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={runningDreamer}
              onClick={() => void handleRunDreamerNow()}
            >
              <Play className="mr-1 size-3" aria-hidden />
              {t('settings.memoryDomains.runDreamerNow', 'Run Dreamer Now')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={loading}
              aria-label={t('settings.memoryDomains.refresh', 'Refresh memory domains')}
              onClick={() => void refresh()}
            >
              <RefreshCw className="size-3.5" aria-hidden />
            </Button>
          </div>
        }
        wrapAction
      />
      <SettingsGroup>
        <div className="divide-y divide-border/70 px-3 py-2">
          {loading && domains.length === 0 ? (
            <p className="py-3 text-xs text-muted-foreground">
              {t('settings.memoryDomains.loading', 'Loading memory domains…')}
            </p>
          ) : domains.length === 0 ? (
            <p className="py-3 text-xs text-muted-foreground">
              {t('settings.memoryDomains.empty', 'No scope memory domains initialized yet.')}
            </p>
          ) : (
            domains.map((domain) => {
              const isShared = domain.scope === 'shared'
              const lines = isShared
                ? domain.status.sharedIndex.lines
                : domain.status.scopeIndex.lines
              const maxLines = isShared
                ? domain.status.sharedIndex.maxLines
                : domain.status.scopeIndex.maxLines
              const isExpanded = expandedScope === domain.scope
              return (
                <div key={domain.scope} className="py-2.5 first:pt-1 last:pb-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{domain.scope}</p>
                      <p className="text-2xs tabular-nums text-muted-foreground">
                        {isShared
                          ? t(
                              'settings.memoryDomains.sharedMetrics',
                              'index.md {{lines}}/{{maxLines}} lines · inbox {{inbox}}',
                              {
                                lines,
                                maxLines,
                                inbox: domain.status.inbox.sharedNotes
                              }
                            )
                          : t(
                              'settings.memoryDomains.scopeMetrics',
                              'SCOPE.md {{lines}}/{{maxLines}} lines · wiki {{pages}}/{{maxPages}} · inbox {{inbox}}',
                              {
                                lines,
                                maxLines,
                                pages: domain.status.scopeWiki.pages,
                                maxPages: domain.status.scopeWiki.maxPages,
                                inbox: domain.status.inbox.scopeNotes
                              }
                            )}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void handleToggleHistory(domain.scope)}
                    >
                      <History className="mr-1 size-3" aria-hidden />
                      {t('settings.memoryDomains.historyButton', '90d Undo ({{count}})', {
                        count: domain.historyCount
                      })}
                    </Button>
                  </div>

                  {isExpanded ? (
                    <div className="mt-2 space-y-1.5 rounded-lg border border-border/70 bg-muted/25 p-2">
                      {loadingHistory ? (
                        <p className="text-2xs text-muted-foreground">
                          {t('settings.memoryDomains.loadingHistory', 'Loading 90-day history…')}
                        </p>
                      ) : historyRows.length === 0 ? (
                        <p className="text-2xs text-muted-foreground">
                          {t(
                            'settings.memoryDomains.noHistory',
                            'No Dreamer snapshots recorded yet.'
                          )}
                        </p>
                      ) : (
                        historyRows.map((row) => {
                          const canUndo = row.kind === 'dreamer' && !undoneIds.has(row.snapshotId)
                          return (
                            <div
                              key={row.snapshotId}
                              className="flex items-center justify-between gap-2 rounded border border-border/60 bg-card/70 px-2 py-1.5 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-foreground">
                                  {row.summary}
                                </p>
                                <p className="text-2xs text-muted-foreground">
                                  {row.batchId} ·{' '}
                                  {new Date(row.createdAt).toLocaleString(intlLocale)}
                                </p>
                              </div>
                              {canUndo ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  disabled={undoingId !== null}
                                  onClick={() => void handleUndo(domain.scope, row.snapshotId)}
                                >
                                  <RotateCcw className="mr-1 size-3" aria-hidden />
                                  {t('settings.memoryDomains.undoAction', 'Undo')}
                                </Button>
                              ) : null}
                            </div>
                          )
                        })
                      )}
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
      </SettingsGroup>
    </div>
  )
}
