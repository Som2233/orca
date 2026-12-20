import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useActiveSkillDiscoveryRuntimeTarget } from '@/hooks/skills/discovery/use-active-skill-discovery-runtime-target'
import {
  createPipelineLibraryRpcClient,
  type PipelineLibraryClient
} from '@/runtime/pipeline-library/pipeline-library-client'
import type {
  PipelineApproveDraftInput,
  PipelineEntry,
  PipelineLibraryListResult,
  PipelineUpdateDraftInput
} from '../../../../shared/pipeline-library/pipeline-library-types'
import {
  deliverPipelinePromptToComposer,
  type PipelineLaunchMode,
  type PipelineLaunchPayload
} from './pipeline-composer-bridge'

const EMPTY_LIST: PipelineLibraryListResult = {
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

function filterPipelines(entries: readonly PipelineEntry[], query: string): PipelineEntry[] {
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

export function usePipelineLibraryDrawerState(args: {
  open: boolean
  initialTab?: 'review' | 'library'
  onOpenChange: (open: boolean) => void
  onFillComposer?: (prompt: string, pipeline: PipelineEntry) => void
  onLaunch?: (payload: PipelineLaunchPayload) => void | Promise<void>
  onChanged?: () => void
  injectedClient?: PipelineLibraryClient
}) {
  const { open, initialTab, onOpenChange, onFillComposer, onLaunch, onChanged, injectedClient } =
    args
  const t = useTranslate()
  const runtimeTarget = useActiveSkillDiscoveryRuntimeTarget()
  const client = useMemo(
    () => injectedClient ?? (runtimeTarget ? createPipelineLibraryRpcClient(runtimeTarget) : null),
    [injectedClient, runtimeTarget]
  )

  const [data, setData] = useState<PipelineLibraryListResult>(EMPTY_LIST)
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [tab, setTab] = useState<'review' | 'library'>(initialTab ?? 'review')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedDraftSlug, setSelectedDraftSlug] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState(false)
  const [pendingSlugs, setPendingSlugs] = useState<Set<string>>(() => new Set())
  const [launchTarget, setLaunchTarget] = useState<PipelineEntry | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    if (!client) {
      return
    }
    setLoading(true)
    setErrorMessage(null)
    try {
      const next = await client.list()
      setData(next)
      setSelectedDraftSlug((current) =>
        current && next.staging.some((item) => item.slug === current)
          ? current
          : (next.staging[0]?.slug ?? null)
      )
      if (
        !initialTab &&
        next.staging.length === 0 &&
        next.active.length + next.disabled.length > 0
      ) {
        setTab('library')
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : t('pipelineLibrary.errors.loadFailed', 'Failed to load pipeline library.')
      )
    } finally {
      setLoading(false)
    }
  }, [client, initialTab, t])

  useEffect(() => {
    if (open) {
      void refresh()
    }
  }, [open, refresh])

  const filteredStaging = useMemo(
    () => filterPipelines(data.staging, searchQuery),
    [data.staging, searchQuery]
  )
  const filteredActive = useMemo(
    () => filterPipelines(data.active, searchQuery),
    [data.active, searchQuery]
  )
  const filteredDisabled = useMemo(
    () => filterPipelines(data.disabled, searchQuery),
    [data.disabled, searchQuery]
  )
  const selectedDraft = useMemo(
    () =>
      filteredStaging.find((entry) => entry.slug === selectedDraftSlug) ??
      filteredStaging[0] ??
      null,
    [filteredStaging, selectedDraftSlug]
  )

  const runDraftAction = async (
    work: (activeClient: PipelineLibraryClient) => Promise<void>,
    fallbackMessage: string
  ) => {
    if (!client || busyAction) {
      return
    }
    setBusyAction(true)
    try {
      await work(client)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : fallbackMessage)
    } finally {
      setBusyAction(false)
    }
  }

  const runSlugAction = async (
    slug: string,
    work: (activeClient: PipelineLibraryClient) => Promise<void>,
    fallbackMessage: string
  ) => {
    if (!client) {
      return
    }
    setPendingSlugs((current) => new Set(current).add(slug))
    try {
      await work(client)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : fallbackMessage)
    } finally {
      setPendingSlugs((current) => {
        const next = new Set(current)
        next.delete(slug)
        return next
      })
    }
  }

  const handleCreateQuickDraft = () =>
    runDraftAction(
      async (activeClient) => {
        const created = await activeClient.createDraft({
          name: t('pipelineLibrary.newDraft.defaultTitle', 'Untitled pipeline'),
          description: t(
            'pipelineLibrary.newDraft.defaultDescription',
            'Reusable workflow packaged as a parameterized skill'
          ),
          body: [
            '## Step 1: Prepare target',
            'Inspect [target_repo] and confirm [target_branch] is ready.',
            '',
            '## Step 2: Execute checks',
            'Run validation commands and summarize results.'
          ].join('\n')
        })
        await refresh()
        setTab('review')
        setSelectedDraftSlug(created.slug)
      },
      t('pipelineLibrary.errors.createFailed', 'Failed to create pipeline draft.')
    )

  const handleSaveDraft = (input: PipelineUpdateDraftInput) =>
    runDraftAction(
      async (activeClient) => {
        await activeClient.updateDraft(input)
        await refresh()
      },
      t('pipelineLibrary.errors.updateFailed', 'Failed to save draft changes.')
    )

  const handleApproveDraft = (input: PipelineApproveDraftInput) =>
    runDraftAction(
      async (activeClient) => {
        await activeClient.approveDraft(input)
        await refresh()
        onChanged?.()
        setTab('library')
      },
      t('pipelineLibrary.errors.approveFailed', 'Failed to approve draft.')
    )

  const handleDiscardDraft = (slug: string) =>
    runDraftAction(
      async (activeClient) => {
        await activeClient.discardDraft(slug)
        await refresh()
      },
      t('pipelineLibrary.errors.discardFailed', 'Failed to discard draft.')
    )

  const handleToggleEnabled = (slug: string, enabled: boolean) =>
    runSlugAction(
      slug,
      async (activeClient) => {
        await activeClient.setEnabled({ slug, enabled })
        await refresh()
        onChanged?.()
      },
      t('pipelineLibrary.errors.toggleFailed', 'Failed to update pipeline state.')
    )

  const handleDeletePipeline = (slug: string) =>
    runSlugAction(
      slug,
      async (activeClient) => {
        await activeClient.deletePipeline(slug)
        await refresh()
        onChanged?.()
      },
      t('pipelineLibrary.errors.deleteFailed', 'Failed to delete pipeline.')
    )

  const handleLaunchSubmit = async (
    pipeline: PipelineEntry,
    values: Record<string, string>,
    mode: PipelineLaunchMode
  ): Promise<void> => {
    if (!client) {
      return
    }
    const rendered = await client.renderLaunchPrompt({
      slug: pipeline.slug,
      values,
      recordUsage: true
    })
    await refresh()
    const payload: PipelineLaunchPayload = {
      prompt: rendered.prompt,
      mode,
      pipeline: rendered.entry,
      resolvedValues: rendered.resolvedValues
    }
    if (mode === 'insert' && onFillComposer) {
      onFillComposer(rendered.prompt, rendered.entry)
    }
    if (onLaunch) {
      await onLaunch(payload)
      onOpenChange(false)
      return
    }
    if (mode === 'insert' && onFillComposer) {
      onOpenChange(false)
      return
    }
    const delivery = await deliverPipelinePromptToComposer(rendered.prompt, mode)
    onOpenChange(false)
    if (delivery.delivered === 'clipboard') {
      toast.success(
        t(
          'pipelineLibrary.launch.copiedFallback',
          'No active chat input found. Launch prompt copied to clipboard.'
        )
      )
    }
  }

  return {
    client,
    data,
    loading,
    errorMessage,
    tab,
    setTab,
    searchQuery,
    setSearchQuery,
    selectedDraft,
    setSelectedDraftSlug,
    filteredStaging,
    filteredActive,
    filteredDisabled,
    busyAction,
    pendingSlugs,
    launchTarget,
    setLaunchTarget,
    refresh,
    handleCreateQuickDraft,
    handleSaveDraft,
    handleApproveDraft,
    handleDiscardDraft,
    handleToggleEnabled,
    handleDeletePipeline,
    handleLaunchSubmit
  }
}
