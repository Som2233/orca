// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { useAppStore } from '@/store/index'
import {
  isRailDestinationShown,
  selectShownRailDestinationsKey
} from '@/components/app-rail/app-rail-destinations'
import { shouldShowKanbanButton } from '@/components/sidebar/chrome/SidebarNav'
import { sanitizeHydratedActiveView } from '@/store/slices/ui/ui-slice-hydration-sanitizers'
import { reconcileProjectKanbanDisabledState } from '@/store/slices/ui/project-kanban-disabled-reconciliation'
import { reconcileAppRailPreview } from '@/store/slices/ui/app-rail-preview-preferences'
import {
  findPrevLiveWorktreeHistoryIndex,
  isLiveEntry,
  setWorktreeNavViewActivator
} from '@/store/slices/ui/workspace-navigation-history'
import {
  executePipelineLaunchSubmit,
  runPipelineListLoad
} from '@/components/pipeline-library/pipeline-library-drawer-actions'
import type {
  PipelineEntry,
  PipelineLibraryListResult
} from '../../../../shared/pipeline-library/pipeline-library-types'
import {
  createAppCommandHandlers,
  type AppShortcutState
} from '@/lib/app-commands/app-command-handlers'
import { buildShortcutDefinitionCatalog } from '@/components/settings/shortcuts/shortcut-definition-catalog'
import { getShortcutsPaneSearchEntries } from '@/components/settings/shortcuts/shortcuts-search'
import { ExperimentalPane } from '@/components/settings/advanced/ExperimentalPane'
import { getExperimentalSearchEntry } from '@/components/settings/advanced/experimental-search'
import { SkillsPageHeader } from '@/components/skills/catalog/SkillsPageHeader'
import { SkillsPageDialogs } from '@/components/skills/SkillsPageDialogs'
import { PipelineLibraryTrigger } from '@/components/pipeline-library/PipelineLibraryTrigger'
import { PipelineLibraryDrawer } from '@/components/pipeline-library/PipelineLibraryDrawer'
import type { PipelineLibraryClient } from '@/runtime/pipeline-library/pipeline-library-client'
import type { ProjectKanbanOverview } from '../../../../shared/project-kanban/project-kanban-types'
import { KanbanHeaderLiveBadge, useProjectKanbanGlobalShortcut } from './KanbanHeaderLiveBadge'

const callRuntimeRpcMock = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const initialStoreState = useAppStore.getState()

function setProjectKanbanFlag(enabled: boolean | undefined): void {
  const base = {
    ...(useAppStore.getState().settings ?? getDefaultSettings('/fixture-home'))
  }
  if (enabled === undefined) {
    delete base.experimentalProjectKanban
  } else {
    base.experimentalProjectKanban = enabled
  }
  useAppStore.setState({ settings: base })
}

function makeOverview(needsYouCount: number, inProgressCount: number): ProjectKanbanOverview {
  return {
    generatedAt: Date.now(),
    includeArchivedDone: false,
    projects: [],
    bots: [],
    cards: [],
    summary: {
      needsYouCount,
      inProgressCount,
      queuedCount: 0,
      recentDoneCount: 0,
      archivedDoneCount: 0
    }
  }
}

function makePipelineClient(): PipelineLibraryClient {
  return {
    list: vi.fn(async () => ({
      staging: [],
      active: [],
      disabled: [],
      counts: { staging: 2, active: 0, disabled: 0, total: 2 },
      tokenBudget: {
        activeEstimatedIndexTokens: 0,
        stagingInjectedTokens: 0 as const,
        disabledInjectedTokens: 0 as const,
        disabledSavedTokens: 0
      }
    })),
    createDraft: vi.fn(),
    updateDraft: vi.fn(),
    approveDraft: vi.fn(),
    discardDraft: vi.fn(),
    setEnabled: vi.fn(),
    deletePipeline: vi.fn(),
    renderLaunchPrompt: vi.fn()
  }
}

function shortcutHandlers(input?: {
  defaultPrevented: boolean
  isComposing: boolean
  target: EventTarget | null
  preventDefault: () => void
}): Map<string, () => boolean> {
  const s = useAppStore.getState()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test shortcut state provides only the fields read by createAppCommandHandlers for view.kanban.
  const state = {
    activeView: s.activeView,
    activeWorktreeId: s.activeWorktreeId,
    actions: { toggleSidebar: () => s.toggleSidebar() },
    creationLayoutActive: false,
    floatingWorkspaceShortcutsActive: false,
    floatingTerminalOpen: false,
    floatingVisibleTabCount: 0,
    keybindings: s.keybindings,
    openFloatingWorkspaceMaximized: () => {},
    pluginCommands: [],
    setFloatingTerminalOpen: () => {},
    terminalShortcutPolicy: undefined,
    workspaceChromeActive: true
  } as unknown as AppShortcutState
  return createAppCommandHandlers(state, input, 'app', true)
}

function ShortcutBridgeHost(): null {
  useProjectKanbanGlobalShortcut()
  return null
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  useAppStore.setState(
    {
      ...initialStoreState,
      settings: getDefaultSettings('/fixture-home'),
      activeView: 'terminal'
    },
    true
  )
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  useAppStore.setState(initialStoreState, true)
  vi.restoreAllMocks()
})

describe('Settings -> Experimental Project Kanban & Pipeline Library toggle', () => {
  it('renders unchecked by default in ExperimentalPane and toggles experimentalProjectKanban immediately', () => {
    const updateSettings = vi.fn()
    const defaults = getDefaultSettings('/fixture-home')
    expect(defaults.experimentalProjectKanban).toBe(false)
    expect(getExperimentalSearchEntry().projectKanban.title).toBe(
      'Project Kanban & Pipeline Library'
    )

    const { rerender } = render(
      <ExperimentalPane
        settings={defaults}
        updateSettings={updateSettings}
        optInOnlyExperimentRows={{ agentDashboard: false }}
      />
    )

    const toggle = screen.getByRole('switch', { name: 'Project Kanban & Pipeline Library' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(toggle)
    expect(updateSettings).toHaveBeenCalledWith({ experimentalProjectKanban: true })

    rerender(
      <ExperimentalPane
        settings={{ ...defaults, experimentalProjectKanban: true }}
        updateSettings={updateSettings}
        optInOnlyExperimentRows={{ agentDashboard: false }}
      />
    )
    expect(
      screen
        .getByRole('switch', { name: 'Project Kanban & Pipeline Library' })
        .getAttribute('aria-checked')
    ).toBe('true')

    fireEvent.click(screen.getByRole('switch', { name: 'Project Kanban & Pipeline Library' }))
    expect(updateSettings).toHaveBeenLastCalledWith({ experimentalProjectKanban: false })
  })
})

describe('Navigation, sidebar, view guards, and live true -> false view exit', () => {
  it('hides Kanban from AppRail and SidebarNav when disabled (even if showKanbanButton is true) and restores when enabled', () => {
    const disabledSettings = {
      ...getDefaultSettings('/fixture-home'),
      showKanbanButton: true,
      experimentalProjectKanban: false
    }
    const enabledSettings = {
      ...disabledSettings,
      experimentalProjectKanban: true
    }

    expect(shouldShowKanbanButton(disabledSettings)).toBe(false)
    expect(isRailDestinationShown({ settings: disabledSettings }, 'kanban')).toBe(false)
    expect(
      isRailDestinationShown(
        {
          settings: disabledSettings,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isRailDestinationShown reads only appRailPreview.preferences.
          appRailPreview: {
            preferences: { showKanbanButton: true }
          } as Parameters<typeof isRailDestinationShown>[0]['appRailPreview']
        },
        'kanban'
      )
    ).toBe(false)
    expect(selectShownRailDestinationsKey({ settings: disabledSettings })).not.toContain('kanban')

    expect(shouldShowKanbanButton(enabledSettings)).toBe(true)
    expect(isRailDestinationShown({ settings: enabledSettings }, 'kanban')).toBe(true)
    expect(selectShownRailDestinationsKey({ settings: enabledSettings })).toContain('kanban')
  })

  it('guards persisted activeView hydration, view open/toggle actions, and immediately exits Kanban on true -> false', () => {
    const disabledSettings = getDefaultSettings('/fixture-home')
    const enabledSettings = { ...disabledSettings, experimentalProjectKanban: true }

    expect(sanitizeHydratedActiveView('kanban', false, undefined)).toBe('terminal')
    expect(sanitizeHydratedActiveView('kanban', false, disabledSettings)).toBe('terminal')
    expect(sanitizeHydratedActiveView('kanban', false, enabledSettings)).toBe('kanban')

    // Disabled: open/toggle/setActiveView cannot land on kanban.
    useAppStore.getState().openKanbanPage()
    expect(useAppStore.getState().activeView).toBe('terminal')
    useAppStore.getState().toggleKanbanPage()
    expect(useAppStore.getState().activeView).toBe('terminal')
    useAppStore.getState().setActiveView('kanban')
    expect(useAppStore.getState().activeView).toBe('terminal')

    // Enable -> navigate to Kanban -> switch true -> false with bridge mounted -> immediately exits Kanban.
    render(<ShortcutBridgeHost />)
    act(() => {
      setProjectKanbanFlag(true)
      useAppStore.getState().openKanbanPage()
    })
    expect(useAppStore.getState().activeView).toBe('kanban')

    act(() => {
      setProjectKanbanFlag(false)
    })
    expect(useAppStore.getState().activeView).toBe('terminal')

    // Also scrub previousViewBeforeSettings if user opened Settings directly from Kanban then toggled off.
    act(() => {
      setProjectKanbanFlag(true)
      useAppStore.getState().openKanbanPage()
      useAppStore.getState().openSettingsPage()
    })
    expect(useAppStore.getState().activeView).toBe('settings')
    expect(useAppStore.getState().previousViewBeforeSettings).toBe('kanban')

    const patch = reconcileProjectKanbanDisabledState(useAppStore.getState(), disabledSettings)
    expect(patch.previousViewBeforeSettings).toBe('terminal')

    act(() => {
      setProjectKanbanFlag(false)
    })
    expect(useAppStore.getState().previousViewBeforeSettings).toBe('terminal')
    act(() => {
      useAppStore.getState().closeSettingsPage()
    })
    expect(useAppStore.getState().activeView).toBe('terminal')
  })
})

describe('KanbanHeaderLiveBadge zero polling and zero RPC when disabled', () => {
  it('renders nothing and fires zero 30s polling or projectKanban.getOverview RPC calls when disabled, then starts/stops cleanly on toggles', async () => {
    vi.useFakeTimers()
    callRuntimeRpcMock.mockResolvedValue(makeOverview(2, 1))

    const { container } = render(
      <TooltipProvider>
        <KanbanHeaderLiveBadge />
      </TooltipProvider>
    )

    // Default false: badge hidden, zero RPCs even across multiple 30s intervals and bots-changed events.
    expect(container.querySelector('[data-kanban-header-badge]')).toBeNull()
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()

    await act(async () => {
      emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID)
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
    expect(container.querySelector('[data-kanban-header-badge]')).toBeNull()

    // Toggle false -> true: fetches immediately and renders live pill.
    await act(async () => {
      setProjectKanbanFlag(true)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-kanban-header-badge]')).not.toBeNull()

    // Toggle true -> false: immediately unmounts pill and halts 30s polling + bots-changed reloads.
    const callsBeforeDisable = callRuntimeRpcMock.mock.calls.length
    await act(async () => {
      setProjectKanbanFlag(false)
      emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID)
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(container.querySelector('[data-kanban-header-badge]')).toBeNull()
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(callsBeforeDisable)
  })
})

describe('view.kanban shortcut gating and keyboard shortcuts settings catalog', () => {
  it('makes view.kanban a strict no-op when disabled and restores toggle when enabled', () => {
    const preventDefault = vi.fn()
    const target = document.createElement('div')
    const input = { defaultPrevented: false, isComposing: false, target, preventDefault }

    // Disabled by default: returns false without preventDefault or opening kanban.
    expect(shortcutHandlers(input).get('view.kanban')?.()).toBe(false)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeView).toBe('terminal')

    // Enabled: toggles kanban on and off cleanly.
    setProjectKanbanFlag(true)
    expect(shortcutHandlers(input).get('view.kanban')?.()).toBe(true)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().activeView).toBe('kanban')

    expect(shortcutHandlers(input).get('view.kanban')?.()).toBe(true)
    expect(useAppStore.getState().activeView).toBe('terminal')
  })

  it('hides view.kanban from shortcut catalog and settings search when disabled and restores when enabled', () => {
    const disabledCatalog = buildShortcutDefinitionCatalog({
      disabledTuiAgents: [],
      pluginCommands: [],
      keybindings: {},
      platform: 'darwin',
      missionControlConflictMessage: '',
      floatingWorkspaceShortcutsActive: false,
      projectKanbanEnabled: false
    })
    expect(disabledCatalog.definitions.map((d) => d.id)).not.toContain('view.kanban')
    expect(disabledCatalog.ignoredConflictActionIds).toContain('view.kanban')

    const enabledCatalog = buildShortcutDefinitionCatalog({
      disabledTuiAgents: [],
      pluginCommands: [],
      keybindings: {},
      platform: 'darwin',
      missionControlConflictMessage: '',
      floatingWorkspaceShortcutsActive: false,
      projectKanbanEnabled: true
    })
    expect(enabledCatalog.definitions.map((d) => d.id)).toContain('view.kanban')

    // Omitted projectKanbanEnabled fails closed just like explicit false.
    const omittedCatalog = buildShortcutDefinitionCatalog({
      disabledTuiAgents: [],
      pluginCommands: [],
      keybindings: {},
      platform: 'darwin',
      missionControlConflictMessage: '',
      floatingWorkspaceShortcutsActive: false
    })
    expect(omittedCatalog.definitions.map((d) => d.id)).not.toContain('view.kanban')
    expect(omittedCatalog.ignoredConflictActionIds).toContain('view.kanban')

    expect(
      getShortcutsPaneSearchEntries({ includeProjectKanban: false }).some((entry) =>
        entry.title.toLowerCase().includes('project board')
      )
    ).toBe(false)
    expect(
      getShortcutsPaneSearchEntries({ includeProjectKanban: true }).some((entry) =>
        entry.title.toLowerCase().includes('project board')
      )
    ).toBe(true)
  })
})

describe('Shared Pipeline Library entrypoints gating and live true -> false drawer close', () => {
  it('hides PipelineLibraryTrigger with zero list RPC when disabled, restores on true, and closes open drawer on true -> false', async () => {
    const client = makePipelineClient()
    const { container } = render(<PipelineLibraryTrigger client={client} />)

    // Disabled by default: nothing rendered and zero pipelineLibrary.list RPC calls.
    expect(container.querySelector('[data-pipeline-library-trigger]')).toBeNull()
    expect(client.list).not.toHaveBeenCalled()

    // Enable: trigger renders and fetches pending badge count.
    act(() => {
      setProjectKanbanFlag(true)
    })
    await waitFor(() => {
      expect(container.querySelector('[data-pipeline-library-trigger]')).not.toBeNull()
      expect(client.list).toHaveBeenCalledTimes(1)
    })

    // Open the drawer, then toggle true -> false: drawer and trigger unmount immediately.
    fireEvent.click(screen.getByRole('button', { name: 'Pipelines' }))
    await waitFor(() => {
      expect(document.querySelector('[data-pipeline-library-drawer]')).not.toBeNull()
    })

    act(() => {
      setProjectKanbanFlag(false)
    })
    expect(document.querySelector('[data-pipeline-library-drawer]')).toBeNull()
    expect(container.querySelector('[data-pipeline-library-trigger]')).toBeNull()

    // Re-enabling shows the trigger cleanly without popping the previously closed drawer back open.
    act(() => {
      setProjectKanbanFlag(true)
    })
    await waitFor(() => {
      expect(container.querySelector('[data-pipeline-library-trigger]')).not.toBeNull()
    })
    expect(document.querySelector('[data-pipeline-library-drawer]')).toBeNull()
  })

  it('closes an explicitly controlled PipelineLibraryDrawer on true -> false and hides SkillsPageHeader/SkillsPageDialogs pipeline entrypoints when disabled', async () => {
    const client = makePipelineClient()
    const onOpenChange = vi.fn()

    // Disabled: SkillsPageDialogs mounts no PipelineLibraryDrawer and SkillsPageHeader omits Pipelines button when callback is undefined.
    const { rerender } = render(
      <TooltipProvider>
        <SkillsPageHeader
          skillCount={0}
          refreshing={false}
          onRefresh={() => {}}
          sourceEntries={[]}
          scannedSourceCount={0}
          hostLabel={null}
          onClose={() => {}}
          onStartShare={() => {}}
          deleteSupported={false}
          deleteUnsupportedReason={null}
          onStartDelete={() => {}}
          onInstallFromLink={() => {}}
          onManageInstalls={() => {}}
          onOpenSharedLinks={() => {}}
          onOpenPipelineLibrary={undefined}
        />
        <SkillsPageDialogs
          runtimeTarget={null}
          shareSkills={[]}
          installLink=""
          installOpen={false}
          managementOpen={false}
          pipelineDrawerOpen={true}
          onCloseShare={() => {}}
          onInstallOpenChange={() => {}}
          onManagementOpenChange={() => {}}
          onPipelineDrawerOpenChange={onOpenChange}
          onPipelineLibraryChanged={() => {}}
        />
        <PipelineLibraryDrawer open={true} onOpenChange={onOpenChange} client={client} />
      </TooltipProvider>
    )

    expect(screen.queryByRole('button', { name: 'Pipelines' })).toBeNull()
    expect(document.querySelector('[data-pipeline-library-drawer]')).toBeNull()
    expect(client.list).not.toHaveBeenCalled()

    // Enable: drawer opens and loads.
    act(() => {
      setProjectKanbanFlag(true)
    })
    rerender(
      <TooltipProvider>
        <SkillsPageHeader
          skillCount={0}
          refreshing={false}
          onRefresh={() => {}}
          sourceEntries={[]}
          scannedSourceCount={0}
          hostLabel={null}
          onClose={() => {}}
          onStartShare={() => {}}
          deleteSupported={false}
          deleteUnsupportedReason={null}
          onStartDelete={() => {}}
          onInstallFromLink={() => {}}
          onManageInstalls={() => {}}
          onOpenSharedLinks={() => {}}
          onOpenPipelineLibrary={() => {}}
        />
        <PipelineLibraryDrawer open={true} onOpenChange={onOpenChange} client={client} />
      </TooltipProvider>
    )
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pipelines', hidden: true })).toBeTruthy()
      expect(document.querySelector('[data-pipeline-library-drawer]')).not.toBeNull()
    })

    // Toggle true -> false: immediately invokes onOpenChange(false) and unmounts drawer.
    act(() => {
      setProjectKanbanFlag(false)
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(document.querySelector('[data-pipeline-library-drawer]')).toBeNull()
  })

  it('skips stale kanban history entries on Back when disabled and visits them when enabled', () => {
    const visited: string[] = []
    setWorktreeNavViewActivator((entry) => {
      visited.push(typeof entry === 'string' ? entry : entry.kind)
      useAppStore.getState().setActiveView(typeof entry === 'string' ? entry : 'automations')
    })
    try {
      const disabledState = {
        ...useAppStore.getState(),
        settings: { ...getDefaultSettings('/fixture-home'), experimentalProjectKanban: false },
        worktreeNavHistory: ['tasks', 'kanban', 'skills'],
        worktreeNavHistoryIndex: 2,
        activeView: 'skills' as const
      }
      expect(isLiveEntry('kanban', disabledState)).toBe(false)
      expect(findPrevLiveWorktreeHistoryIndex(disabledState)).toBe(0)

      useAppStore.setState(disabledState)
      useAppStore.getState().goBackWorktree()
      expect(visited).toEqual(['tasks'])
      expect(useAppStore.getState().activeView).toBe('tasks')
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(0)

      // When enabled, kanban is live and Back lands on it cleanly.
      visited.length = 0
      useAppStore.setState({
        settings: { ...getDefaultSettings('/fixture-home'), experimentalProjectKanban: true },
        worktreeNavHistory: ['tasks', 'kanban', 'skills'],
        worktreeNavHistoryIndex: 2,
        activeView: 'skills'
      })
      expect(isLiveEntry('kanban', useAppStore.getState())).toBe(true)
      useAppStore.getState().goBackWorktree()
      expect(visited).toEqual(['kanban'])
      expect(useAppStore.getState().activeView).toBe('kanban')
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(1)
    } finally {
      setWorktreeNavViewActivator(null)
    }
  })

  it('keeps appRailPreview.activeView sanitized when settings broadcast disables kanban', () => {
    const store = useAppStore.getState()
    const preview = {
      activeView: 'kanban' as const,
      sidebarOpen: true,
      sidebarBody: 'workspaces' as const,
      workspaceIdAtCursor: null,
      history: { worktreeNavHistory: [], worktreeNavHistoryIndex: -1 },
      page: {
        previousViewBeforeTasks: 'terminal' as const,
        previousViewBeforeKanban: 'terminal' as const,
        previousViewBeforeSettings: 'terminal' as const,
        previousViewBeforeActivity: 'terminal' as const,
        previousViewBeforeAutomations: 'terminal' as const,
        previousViewBeforeSpace: 'terminal' as const,
        previousViewBeforeSkills: 'terminal' as const,
        previousViewBeforeMobile: 'terminal' as const,
        previousViewBeforePlugins: 'terminal' as const,
        previousViewBeforeArtifacts: 'terminal' as const,
        taskPageData: {},
        githubTaskDrawerWorkItem: null,
        automationsPageBotFilterRequest: null,
        automationsPageLocationRequest: null,
        pendingAutomationRunNavigation: null
      },
      preferences: {},
      preferenceEdits: new Map<string, symbol>(),
      saving: false,
      startedAt: 0
    }
    const nextSettings = {
      ...getDefaultSettings('/fixture-home'),
      experimentalProjectKanban: false
    }
    const nextAppRailPreview =
      reconcileAppRailPreview(store, preview, {
        experimentalProjectKanban: false
      }).appRailPreview ?? preview
    const merged = {
      appRailPreview: nextAppRailPreview,
      ...reconcileProjectKanbanDisabledState(
        { ...store, appRailPreview: nextAppRailPreview },
        nextSettings
      )
    }
    expect(merged.appRailPreview?.activeView).toBe('terminal')
  })

  it('drops stale in-flight pipeline list responses and aborts mid-flight launch submits when disabled', async () => {
    setProjectKanbanFlag(true)

    // 1. Stale list load response after toggle/sequence change must not overwrite state.
    let resolveSlow!: (value: PipelineLibraryListResult) => void
    const slowPromise = new Promise<PipelineLibraryListResult>((res) => {
      resolveSlow = res
    })
    const staleResult: PipelineLibraryListResult = {
      staging: [],
      active: [],
      disabled: [],
      counts: { staging: 9, active: 0, disabled: 0, total: 9 },
      tokenBudget: {
        activeEstimatedIndexTokens: 0,
        stagingInjectedTokens: 0,
        disabledInjectedTokens: 0,
        disabledSavedTokens: 0
      }
    }
    const listClient = {
      ...makePipelineClient(),
      list: vi.fn(() => slowPromise)
    }
    const setData = vi.fn()
    const setLoading = vi.fn()
    let currentSeq = 1
    const loadPromise = runPipelineListLoad({
      client: listClient,
      allowAutoSwitchTab: false,
      fallbackError: 'failed',
      isCurrent: () =>
        currentSeq === 1 && useAppStore.getState().settings?.experimentalProjectKanban === true,
      setLoading,
      setErrorMessage: vi.fn(),
      setData,
      setSelectedDraftSlug: vi.fn(),
      setTab: vi.fn()
    })
    // Simulate rapid disable before slow response resolves.
    currentSeq = 2
    setProjectKanbanFlag(false)
    resolveSlow(staleResult)
    await loadPromise
    expect(setData).not.toHaveBeenCalled()

    // 2. Mid-flight launch submit aborts cleanly when disabled while awaiting renderLaunchPrompt.
    setProjectKanbanFlag(true)
    let resolveRender!: (value: {
      slug: string
      name: string
      prompt: string
      entry: PipelineEntry
      resolvedValues: Record<string, string>
      usedDefaults: string[]
    }) => void
    const renderPromise = new Promise<{
      slug: string
      name: string
      prompt: string
      entry: PipelineEntry
      resolvedValues: Record<string, string>
      usedDefaults: string[]
    }>((res) => {
      resolveRender = res
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch submit test reads only slug and entry pass-through fields.
    const fakeEntry = { slug: 'demo-pipe', name: 'Demo Pipe' } as unknown as PipelineEntry
    const launchClient = {
      ...makePipelineClient(),
      renderLaunchPrompt: vi.fn(() => renderPromise)
    }
    const onLaunch = vi.fn()
    const onOpenChange = vi.fn()
    const submitPromise = executePipelineLaunchSubmit({
      client: launchClient,
      pipeline: fakeEntry,
      values: {},
      mode: 'dispatch',
      onLaunch,
      onOpenChange,
      refresh: vi.fn(async () => undefined),
      deliveryFailedMessage: 'failed',
      copiedFallbackMessage: 'copied'
    })
    setProjectKanbanFlag(false)
    resolveRender({
      slug: 'demo-pipe',
      name: 'Demo Pipe',
      prompt: 'Run demo',
      entry: fakeEntry,
      resolvedValues: {},
      usedDefaults: []
    })
    await submitPromise
    expect(onLaunch).not.toHaveBeenCalled()
    expect(launchClient.renderLaunchPrompt).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
