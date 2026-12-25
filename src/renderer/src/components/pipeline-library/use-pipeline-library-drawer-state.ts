import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  createPipelineLibraryRpcClient,
  type PipelineLibraryClient
} from '@/runtime/pipeline-library/pipeline-library-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  PipelineApproveDraftInput,
  PipelineEntry,
  PipelineLibraryListResult,
  PipelineUpdateDraftInput
} from '../../../../shared/pipeline-library/pipeline-library-types'
import type { PipelineLaunchMode, PipelineLaunchPayload } from './pipeline-composer-bridge'
import type { PipelineReviewDraftCache } from './pipeline-review-draft-cache'
import {
  EMPTY_PIPELINE_LIST,
  executePipelineLaunchSubmit,
  filterPipelinesByQuery,
  runGuardedPipelineDraftAction,
  runGuardedPipelineSlugAction,
  runPipelineListLoad
} from './pipeline-library-drawer-actions'

export function usePipelineLibraryDrawerState(args: {
  open: boolean
  initialTab?: 'review' | 'library'
  runtimeTarget?: RuntimeClientTarget | null
  onOpenChange: (open: boolean) => void
  onFillComposer?: (prompt: string, pipeline: PipelineEntry) => void
  onLaunch?: (payload: PipelineLaunchPayload) => void | Promise<void>
  onChanged?: () => void
  injectedClient?: PipelineLibraryClient
}) {
  const {
    open,
    initialTab,
    runtimeTarget,
    onOpenChange,
    onFillComposer,
    onLaunch,
    onChanged,
    injectedClient
  } = args
  const t = useTranslate()
  const client = useMemo(
    () => injectedClient ?? (runtimeTarget ? createPipelineLibraryRpcClient(runtimeTarget) : null),
    [injectedClient, runtimeTarget]
  )

  const [data, setData] = useState<PipelineLibraryListResult>(EMPTY_PIPELINE_LIST)
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [tab, setTab] = useState<'review' | 'library'>(initialTab ?? 'review')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedDraftSlug, setSelectedDraftSlug] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState(false)
  const [pendingSlugs, setPendingSlugs] = useState<Set<string>>(() => new Set())
  const [launchTarget, setLaunchTarget] = useState<PipelineEntry | null>(null)
  const [draftEditsBySlug, setDraftEditsBySlug] = useState<
    Record<string, PipelineReviewDraftCache>
  >(() => ({}))
  const didInitialOpenLoadRef = useRef(false)
  const mountedRef = useMountedRef()
  const openRef = useRef(open)
  const requestSeqRef = useRef(0)
  useLayoutEffect(() => {
    openRef.current = open
  }, [open])

  const loadList = useCallback(
    async (allowAutoSwitchTab: boolean): Promise<void> => {
      if (!client) {
        return
      }
      const seq = ++requestSeqRef.current
      await runPipelineListLoad({
        client,
        allowAutoSwitchTab,
        initialTab,
        fallbackError: t('pipelineLibrary.errors.loadFailed', 'Failed to load pipeline library.'),
        isCurrent: () => mountedRef.current && openRef.current && seq === requestSeqRef.current,
        setLoading,
        setErrorMessage,
        setData,
        setSelectedDraftSlug,
        setTab
      })
    },
    [client, initialTab, mountedRef, t]
  )

  const refresh = useCallback((): Promise<void> => loadList(false), [loadList])
  const setCachedDraftEdit = useCallback((slug: string, next: PipelineReviewDraftCache): void => {
    setDraftEditsBySlug((current) => ({ ...current, [slug]: next }))
  }, [])
  const clearCachedDraftEdit = useCallback((slug: string): void => {
    setDraftEditsBySlug((current) => {
      if (!(slug in current)) {
        return current
      }
      const next = { ...current }
      delete next[slug]
      return next
    })
  }, [])

  useEffect(() => {
    if (!open) {
      didInitialOpenLoadRef.current = false
      requestSeqRef.current += 1
      return
    }
    const allowAutoSwitchTab = !didInitialOpenLoadRef.current
    didInitialOpenLoadRef.current = true
    void loadList(allowAutoSwitchTab)
    return () => {
      requestSeqRef.current += 1
    }
  }, [open, loadList])

  const filteredStaging = useMemo(
    () => filterPipelinesByQuery(data.staging, searchQuery),
    [data.staging, searchQuery]
  )
  const filteredActive = useMemo(
    () => filterPipelinesByQuery(data.active, searchQuery),
    [data.active, searchQuery]
  )
  const filteredDisabled = useMemo(
    () => filterPipelinesByQuery(data.disabled, searchQuery),
    [data.disabled, searchQuery]
  )
  const selectedDraft = useMemo(
    () =>
      filteredStaging.find((entry) => entry.slug === selectedDraftSlug) ??
      filteredStaging[0] ??
      null,
    [filteredStaging, selectedDraftSlug]
  )

  const runDraftAction = (
    work: (activeClient: PipelineLibraryClient) => Promise<void>,
    fallbackMessage: string
  ): Promise<void> => {
    if (!client || busyAction) {
      return Promise.resolve()
    }
    return runGuardedPipelineDraftAction({
      client,
      work,
      fallbackMessage,
      setBusyAction,
      setErrorMessage
    })
  }

  const runSlugAction = (
    slug: string,
    work: (activeClient: PipelineLibraryClient) => Promise<void>,
    fallbackMessage: string
  ): Promise<void> => {
    if (!client) {
      return Promise.resolve()
    }
    return runGuardedPipelineSlugAction({
      client,
      slug,
      work,
      fallbackMessage,
      setPendingSlugs,
      setErrorMessage
    })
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
          body: t(
            'pipelineLibrary.newDraft.defaultBody',
            '## Step 1: Prepare target\nInspect [target_repo] and confirm [target_branch] is ready.\n\n## Step 2: Execute checks\nRun validation commands and summarize results.'
          )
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
        clearCachedDraftEdit(input.slug)
        await refresh()
      },
      t('pipelineLibrary.errors.updateFailed', 'Failed to save draft changes.')
    )

  const handleApproveDraft = (input: PipelineApproveDraftInput) =>
    runDraftAction(
      async (activeClient) => {
        await activeClient.approveDraft(input)
        clearCachedDraftEdit(input.slug)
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
        clearCachedDraftEdit(slug)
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

  const handleLaunchSubmit = (
    pipeline: PipelineEntry,
    values: Record<string, string>,
    mode: PipelineLaunchMode
  ): Promise<void> => {
    if (!client) {
      return Promise.resolve()
    }
    return executePipelineLaunchSubmit({
      client,
      pipeline,
      values,
      mode,
      onFillComposer,
      onLaunch,
      onOpenChange,
      refresh,
      deliveryFailedMessage: t(
        'pipelineLibrary.launch.deliveryFailed',
        'No active chat session was found and copying to clipboard failed. Open a chat session and try again.'
      ),
      copiedFallbackMessage: t(
        'pipelineLibrary.launch.copiedFallback',
        'No active chat input found. Launch prompt copied to clipboard.'
      ),
      shouldAbort: () => !mountedRef.current
    })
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
    draftEditsBySlug,
    setCachedDraftEdit,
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
