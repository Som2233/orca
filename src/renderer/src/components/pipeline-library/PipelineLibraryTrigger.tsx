import { useCallback, useEffect, useMemo, useState } from 'react'
import { Layers } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { usePipelineDrawerToggleState } from './use-pipeline-drawer-toggle-state'
import {
  createPipelineLibraryRpcClient,
  type PipelineLibraryClient
} from '@/runtime/pipeline-library/pipeline-library-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PipelineEntry } from '../../../../shared/pipeline-library/pipeline-library-types'
import type { PipelineLaunchPayload } from './pipeline-composer-bridge'
import { PipelineLibraryDrawer } from './PipelineLibraryDrawer'

export type PipelineLibraryTriggerProps = {
  /** Host runtime target (pass LOCAL_RUNTIME_CLIENT_TARGET in standalone popout windows). */
  runtimeTarget?: RuntimeClientTarget | null
  /** Optional injectable client for tests or custom hosts. */
  client?: PipelineLibraryClient
  initialTab?: 'review' | 'library'
  onFillComposer?: (prompt: string, pipeline: PipelineEntry) => void
  onLaunch?: (payload: PipelineLaunchPayload) => void | Promise<void>
  onChanged?: () => void
  variant?: 'ghost' | 'outline' | 'secondary'
  size?: 'xs' | 'sm' | 'toolbar'
  className?: string
}

async function fetchPendingReviewCount(
  client: PipelineLibraryClient,
  isCancelled: () => boolean,
  setPendingCount: (count: number) => void
): Promise<void> {
  try {
    const result = await client.list()
    if (!isCancelled()) {
      setPendingCount(result.counts.staging)
    }
  } catch {
    // Keep last known count when host is temporarily unreachable.
  }
}

/** Self-contained trigger button with pending-review badge and slide-over Pipeline Library drawer. */
export function PipelineLibraryTrigger({
  runtimeTarget,
  client: injectedClient,
  initialTab,
  onFillComposer,
  onLaunch,
  onChanged,
  variant = 'outline',
  size = 'xs',
  className
}: PipelineLibraryTriggerProps): React.JSX.Element | null {
  const t = useTranslate()
  const { enabled: projectKanbanEnabled, open, setOpen } = usePipelineDrawerToggleState()
  const [pendingCount, setPendingCount] = useState(0)
  const client = useMemo(
    () => injectedClient ?? (runtimeTarget ? createPipelineLibraryRpcClient(runtimeTarget) : null),
    [injectedClient, runtimeTarget]
  )

  const refreshPendingCount = useCallback(
    (isCancelled: () => boolean): void => {
      if (!client) {
        return
      }
      void fetchPendingReviewCount(client, isCancelled, setPendingCount)
    },
    [client]
  )

  useEffect(() => {
    if (!projectKanbanEnabled) {
      return
    }
    let cancelled = false
    refreshPendingCount(() => cancelled)
    return () => {
      cancelled = true
    }
  }, [projectKanbanEnabled, refreshPendingCount, open])

  if (!projectKanbanEnabled) {
    return null
  }

  const label = t('pipelineLibrary.trigger.label', 'Pipelines')

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        data-pipeline-library-trigger="true"
        disabled={!client}
        aria-label={label}
        onClick={() => setOpen((current) => !current)}
      >
        <Layers className="size-3.5" />
        <span>{label}</span>
        {pendingCount > 0 ? (
          <Badge variant="compactOutline" data-pipeline-pending-badge="true">
            {pendingCount}
          </Badge>
        ) : null}
      </Button>

      <PipelineLibraryDrawer
        open={open}
        onOpenChange={setOpen}
        initialTab={initialTab}
        runtimeTarget={runtimeTarget}
        client={injectedClient}
        onFillComposer={onFillComposer}
        onLaunch={onLaunch}
        onChanged={() => {
          refreshPendingCount(() => false)
          onChanged?.()
        }}
      />
    </>
  )
}
