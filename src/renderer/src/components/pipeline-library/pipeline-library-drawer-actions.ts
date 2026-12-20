import { toast } from 'sonner'
import type { PipelineLibraryClient } from '@/runtime/pipeline-library/pipeline-library-client'
import type {
  PipelineEntry,
  PipelineLibraryListResult
} from '../../../../shared/pipeline-library/pipeline-library-types'
import {
  deliverPipelinePromptToComposer,
  type PipelineLaunchMode,
  type PipelineLaunchPayload
} from './pipeline-composer-bridge'

export const EMPTY_PIPELINE_LIST: PipelineLibraryListResult = {
  staging: [],
  active: [],
  disabled: [],
  counts: { staging: 0, active: 0, disabled: 0, total: 0 },
  tokenBudget: {
    activeEstimatedIndexTokens: 0,
    stagingInjectedTokens: 0,
    disabledInjectedTokens: 0,
    disabledSavedTokens: 0
  }
}

export function filterPipelinesByQuery(
  entries: readonly PipelineEntry[],
  query: string
): PipelineEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return [...entries]
  }
  return entries.filter((entry) =>
    `${entry.slug} ${entry.name} ${entry.description} ${entry.scope} ${entry.source?.title ?? ''} ${entry.slots.map((s) => s.name).join(' ')}`
      .toLowerCase()
      .includes(needle)
  )
}

export async function runPipelineListLoad(args: {
  client: PipelineLibraryClient
  allowAutoSwitchTab: boolean
  initialTab?: 'review' | 'library'
  fallbackError: string
  setLoading: (loading: boolean) => void
  setErrorMessage: (message: string | null) => void
  setData: (next: PipelineLibraryListResult) => void
  setSelectedDraftSlug: React.Dispatch<React.SetStateAction<string | null>>
  setTab: (tab: 'review' | 'library') => void
}): Promise<void> {
  args.setLoading(true)
  args.setErrorMessage(null)
  try {
    const next = await args.client.list()
    args.setData(next)
    args.setSelectedDraftSlug((current) =>
      current && next.staging.some((item) => item.slug === current)
        ? current
        : (next.staging[0]?.slug ?? null)
    )
    if (
      args.allowAutoSwitchTab &&
      !args.initialTab &&
      next.staging.length === 0 &&
      next.active.length + next.disabled.length > 0
    ) {
      args.setTab('library')
    }
  } catch (error) {
    args.setErrorMessage(error instanceof Error ? error.message : args.fallbackError)
  } finally {
    args.setLoading(false)
  }
}

export async function runGuardedPipelineDraftAction(args: {
  client: PipelineLibraryClient
  work: (activeClient: PipelineLibraryClient) => Promise<void>
  fallbackMessage: string
  setBusyAction: (busy: boolean) => void
  setErrorMessage: (message: string | null) => void
}): Promise<void> {
  args.setBusyAction(true)
  try {
    await args.work(args.client)
  } catch (error) {
    args.setErrorMessage(error instanceof Error ? error.message : args.fallbackMessage)
  } finally {
    args.setBusyAction(false)
  }
}

export async function runGuardedPipelineSlugAction(args: {
  client: PipelineLibraryClient
  slug: string
  work: (activeClient: PipelineLibraryClient) => Promise<void>
  fallbackMessage: string
  setPendingSlugs: React.Dispatch<React.SetStateAction<Set<string>>>
  setErrorMessage: (message: string | null) => void
}): Promise<void> {
  args.setPendingSlugs((current) => new Set(current).add(args.slug))
  try {
    await args.work(args.client)
  } catch (error) {
    args.setErrorMessage(error instanceof Error ? error.message : args.fallbackMessage)
  } finally {
    args.setPendingSlugs((current) => {
      const next = new Set(current)
      next.delete(args.slug)
      return next
    })
  }
}

export async function executePipelineLaunchSubmit(args: {
  client: PipelineLibraryClient
  pipeline: PipelineEntry
  values: Record<string, string>
  mode: PipelineLaunchMode
  onFillComposer?: (prompt: string, pipeline: PipelineEntry) => void
  onLaunch?: (payload: PipelineLaunchPayload) => void | Promise<void>
  onOpenChange: (open: boolean) => void
  refresh: () => Promise<void>
  deliveryFailedMessage: string
  copiedFallbackMessage: string
}): Promise<void> {
  const { client, pipeline, values, mode, onFillComposer, onLaunch, onOpenChange, refresh } = args
  // Never increment usageCount before delivery succeeds or during 'insert' (composer tweak) mode.
  const rendered = await client.renderLaunchPrompt({
    slug: pipeline.slug,
    values,
    recordUsage: false
  })
  const payload: PipelineLaunchPayload = {
    prompt: rendered.prompt,
    mode,
    pipeline: rendered.entry,
    resolvedValues: rendered.resolvedValues
  }

  if (mode === 'insert' && onFillComposer) {
    onFillComposer(rendered.prompt, rendered.entry)
    onOpenChange(false)
    return
  }
  if (onLaunch) {
    await onLaunch(payload)
    if (mode === 'dispatch') {
      await client.renderLaunchPrompt({
        slug: pipeline.slug,
        values,
        recordUsage: true,
        status: 'succeeded'
      })
      await refresh()
    }
    onOpenChange(false)
    return
  }

  const delivery = await deliverPipelinePromptToComposer(rendered.prompt, mode)
  if (delivery.delivered === 'none') {
    throw new Error(args.deliveryFailedMessage)
  }

  if (mode === 'dispatch' && delivery.delivered === 'composer') {
    await client.renderLaunchPrompt({
      slug: pipeline.slug,
      values,
      recordUsage: true,
      status: 'succeeded'
    })
    await refresh()
  }

  onOpenChange(false)
  if (delivery.delivered === 'composer' && mode === 'insert' && delivery.focusComposer) {
    const refocus = delivery.focusComposer
    window.setTimeout(() => refocus(), 0)
  }
  if (delivery.delivered === 'clipboard') {
    toast.success(args.copiedFallbackMessage)
  }
}
