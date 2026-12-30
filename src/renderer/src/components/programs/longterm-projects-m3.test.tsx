// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BotProgramsQuickSection } from '@/components/bots/BotProgramsQuickSection'
import {
  BotItemProgramBadge,
  BotItemProgramBanner
} from '@/components/bots/items/BotItemProgramBadge'
import {
  BotItemsProgramFilterBar,
  filterBotItemGroupsByProgram,
  useProgramFilteredBotItemsList,
  type BotItemsProgramFilter
} from '@/components/bots/items/BotItemsProgramFilterBar'
import { BotItemsSection } from '@/components/bots/items/BotItemsSection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { BOT_ITEM_NO_FILTER, type BotItemGroups } from '../../../../shared/bots/bot-item-groups'
import type { BotItemsShownList } from '@/components/bots/items/use-bot-items-shown-list'
import LongTermProjectsPage from './LongTermProjectsPage'
import {
  refreshLongTermPrograms,
  resetLongTermProgramsCacheForTests,
  type LongTermProgramSummaryView
} from './programs-client'

const { callBotRpcMock, openProgramsPageMock, setSelectedProgramIdMock, readCasDeliverableMock } =
  vi.hoisted(() => ({
    callBotRpcMock: vi.fn(),
    openProgramsPageMock: vi.fn(),
    setSelectedProgramIdMock: vi.fn(),
    readCasDeliverableMock: vi.fn()
  }))

let storeSelectedProgramId: string | null = 'prog-ops'

vi.mock('@/lib/bot-hosts', () => ({
  ownBotHost: () => 'local',
  callBotRpc: (...args: unknown[]) => callBotRpcMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => [],
  openBotHome: vi.fn()
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => []
}))

vi.mock('@/store/actions', () => ({
  appStoreActions: {
    openProgramsPage: (id?: string | null) => {
      storeSelectedProgramId = id ?? null
      openProgramsPageMock(id)
    },
    setSelectedProgramId: (id: string | null) => {
      storeSelectedProgramId = id
      setSelectedProgramIdMock(id)
    },
    setActiveView: vi.fn(),
    openSettingsTarget: vi.fn(),
    openSettingsPage: vi.fn()
  }
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (key: string) => (key === 'selectedProgramId' ? storeSelectedProgramId : null)
}))

vi.mock('@/store/index', () => {
  const storeState = {
    primaryBotId: 'bot-main',
    settings: { experimentalAppRail: true, appRailAutoHide: false },
    appRailIntroStage: null
  }
  const useAppStore = (selector?: (s: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState
  useAppStore.getState = () => storeState
  return { useAppStore }
})

vi.mock('@/components/artifacts/deliverables-cas-client', () => ({
  readCasDeliverableClient: (...args: unknown[]) => readCasDeliverableMock(...args)
}))

vi.mock('@/components/comment-markdown/CommentMarkdown', () => ({
  default: ({ content }: { content: string }) => <div data-markdown-preview="">{content}</div>
}))

vi.mock('@/lib/files/os-open/reveal-in-file-manager', () => ({
  revealInFileManager: vi.fn()
}))

function makeProgram(
  overrides: Partial<LongTermProgramSummaryView> = {}
): LongTermProgramSummaryView {
  return {
    programId: 'prog-ops',
    manifest: {
      schemaVersion: 1,
      programId: 'prog-ops',
      title: 'Account Stewardship',
      scopeTag: 'ops',
      scopeKey: 'scope-ops',
      mountsRef: {
        readOnlyPaths: ['/refs/handbook'],
        writablePaths: ['/work/reports'],
        worktreeRepos: [],
        exclusiveResources: ['account:demo-01']
      },
      parentItemNumber: 5,
      phase: 'observe',
      defaultMandateTier: 'M2_REVERSIBLE_ROUTINE',
      observeStartedAt: '2026-12-28T00:00:00.000Z',
      observeMinDays: 7,
      ownerPrincipal: 'orca:owner',
      allowedPrincipals: ['orca:owner'],
      notes: 'Monitor weekly account metrics.'
    },
    approvedByOwnerAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
    observeDayNumber: 3,
    writeLocked: true,
    scopeRules: {
      exists: true,
      relativePath: 'scopes/scope-ops/SCOPE.md',
      lines: ['Never post externally without local confirmation.'],
      lineCount: 4
    },
    subtasks: [
      {
        id: 't-1',
        title: 'Inspect weekly health metrics',
        status: 'auto_checked',
        updatedAt: '2026-12-30T00:00:00.000Z'
      }
    ],
    externalChannels: [
      {
        anchorType: 'slack_thread',
        anchorKey: 'slack:T1:C9',
        targetBotId: 'bot-ops',
        requiresOutboundConfirm: true
      }
    ],
    participantBotIds: ['bot-ops'],
    deliverables: [
      {
        sha256: 'a'.repeat(64),
        fileName: 'scope-ops-weekly.md',
        title: 'Weekly Health Report',
        summary: 'All indicators normal.',
        sizeBytes: 512,
        mimeKind: 'markdown',
        previewable: true,
        updatedAt: 1_700_000_000_000,
        resolvedPath: '/cas/scope-ops-weekly.md'
      }
    ],
    ...overrides
  }
}

function makeBotItem(uid: string, programId?: string | null): BotItem {
  return {
    uid,
    number: 1,
    owner: { botId: 'bot-main', name: 'Main' },
    title: `Task ${uid}`,
    doneMeans: null,
    description: null,
    status: 'working',
    chat: { id: 'chat-1', kind: 'home', title: null },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    closedAt: null,
    ...(programId !== undefined ? { programId } : {})
  }
}

describe('Module 3 Long-Term Projects widescreen page & Right Sidebar bidirectional sync', () => {
  beforeEach(() => {
    storeSelectedProgramId = 'prog-ops'
    callBotRpcMock.mockReset()
    openProgramsPageMock.mockReset()
    setSelectedProgramIdMock.mockReset()
    readCasDeliverableMock.mockReset()
    resetLongTermProgramsCacheForTests()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders widescreen project cards with trial guardrail, confirms phase transition, and opens split deliverable reader', async () => {
    let currentPhase: 'observe' | 'active' = 'observe'
    callBotRpcMock.mockImplementation(
      async (_host: unknown, method: string, params?: { nextPhase?: 'observe' | 'active' }) => {
        if (method === 'harness.programs.list') {
          const base = makeProgram()
          return {
            programs: [
              {
                ...base,
                writeLocked: currentPhase === 'observe',
                observeDayNumber: currentPhase === 'observe' ? 3 : null,
                manifest: { ...base.manifest, phase: currentPhase }
              }
            ],
            generatedAt: Date.now()
          }
        }
        if (method === 'harness.programs.transitionPhase') {
          currentPhase = params?.nextPhase ?? 'active'
          return {
            programId: 'prog-ops',
            phase: currentPhase,
            writeLocked: currentPhase === 'observe'
          }
        }
        return {}
      }
    )
    readCasDeliverableMock.mockResolvedValue({
      ok: true,
      sha256: 'a'.repeat(64),
      fileName: 'scope-ops-weekly.md',
      resolvedPath: '/cas/scope-ops-weekly.md',
      sizeBytes: 512,
      extension: 'md',
      mimeKind: 'markdown',
      previewable: true,
      truncated: false,
      previewText: '# Weekly Report\nEverything looks green.'
    })

    render(<LongTermProjectsPage />)

    await waitFor(() => {
      expect(screen.getByText('Trial · Read-only protection is active')).toBeTruthy()
    })
    expect(screen.getByText('Never post externally without local confirmation.')).toBeTruthy()
    expect(screen.getByText('Inspect weekly health metrics')).toBeTruthy()
    expect(screen.getByText('Auto-checked')).toBeTruthy()
    expect(screen.getByText('Exclusive protection')).toBeTruthy()

    // Click deliverable -> opens split reader drawer
    fireEvent.click(screen.getByText('Weekly Health Report'))
    await waitFor(() => {
      expect(screen.getByText(/Everything looks green/)).toBeTruthy()
    })

    // Promote observe -> active through local-only confirmation dialog
    fireEvent.click(screen.getByRole('button', { name: 'Switch to running' }))
    await waitFor(() => {
      expect(screen.getByText('Local confirmation only')).toBeTruthy()
    })
    const confirmButtons = screen.getAllByRole('button', { name: 'Switch to running' })
    fireEvent.click(confirmButtons.at(-1)!)

    await waitFor(() => {
      expect(callBotRpcMock).toHaveBeenCalledWith('local', 'harness.programs.transitionPhase', {
        programId: 'prog-ops',
        nextPhase: 'active'
      })
    })
    await waitFor(() => {
      expect(screen.getByText('Running under project guardrails')).toBeTruthy()
    })
  })

  it('syncs Right Sidebar quick-jump list, project filter pills (including One-off fallback), row badges, and item detail banner', async () => {
    callBotRpcMock.mockResolvedValue({
      programs: [makeProgram()],
      generatedAt: Date.now()
    })
    await refreshLongTermPrograms()

    const onFilterChange = vi.fn()
    render(
      <div>
        <BotProgramsQuickSection />
        <BotItemsProgramFilterBar value="all" onChange={onFilterChange} hasItems />
        <BotItemProgramBadge programId="prog-ops" />
        <BotItemProgramBadge programId={null} />
        <BotItemProgramBanner programId="prog-ops" />
        <BotItemProgramBanner programId={null} />
      </div>
    )

    // Quick section jumps directly to widescreen project view
    const quickRow = document.querySelector(
      '[data-bot-program-quick-row="prog-ops"]'
    ) as HTMLElement
    expect(quickRow).toBeTruthy()
    fireEvent.click(quickRow)
    expect(openProgramsPageMock).toHaveBeenCalledWith('prog-ops')

    // Filter pills include All, project short name, and One-off
    fireEvent.click(screen.getByRole('tab', { name: 'One-off' }))
    expect(onFilterChange).toHaveBeenCalledWith('adhoc')

    // Item badges & banners clearly distinguish project-scoped vs legacy One-off items
    expect(screen.getByText('Scope: One-off item')).toBeTruthy()
    const banner = document.querySelector(
      '[data-bot-item-program-banner="prog-ops"]'
    ) as HTMLElement
    expect(banner).toBeTruthy()
    fireEvent.click(banner)
    expect(openProgramsPageMock).toHaveBeenCalledTimes(2)

    // Group filtering accurately isolates linked vs legacy unlinked items
    const groups: BotItemGroups = {
      needs_you: [],
      working: [makeBotItem('i-proj', 'prog-ops'), makeBotItem('i-legacy', null)],
      waiting: [],
      planned: [],
      snoozed: [],
      stale: [],
      closed: []
    }
    expect(
      filterBotItemGroupsByProgram(groups, 'program:prog-ops').working.map((i) => i.uid)
    ).toEqual(['i-proj'])
    expect(filterBotItemGroupsByProgram(groups, 'adhoc').working.map((i) => i.uid)).toEqual([
      'i-legacy'
    ])
  })

  it('M-06: opens exact scopes/<scopeKey>/SCOPE.md rules drawer instead of generic Settings -> Bots', async () => {
    const openFilePathMock = vi.fn().mockResolvedValue(true)
    ;(window as unknown as { api?: unknown }).api = {
      shell: { openFilePath: openFilePathMock }
    }
    callBotRpcMock.mockImplementation(async (_host: unknown, method: string) => {
      if (method === 'harness.programs.list') {
        return {
          programs: [
            makeProgram({
              scopeRules: {
                exists: true,
                relativePath: 'scopes/scope-ops/SCOPE.md',
                resolvedPath: '/memory/scopes/scope-ops/SCOPE.md',
                lines: ['Never post externally without local confirmation.'],
                lineCount: 4
              }
            })
          ],
          generatedAt: Date.now()
        }
      }
      if (method === 'memory.show') {
        return {
          scope: 'scope-ops',
          relativePath: 'scopes/scope-ops/SCOPE.md',
          resolvedPath: '/memory/scopes/scope-ops/SCOPE.md',
          exists: true,
          content: '# Project Rules\n- Never post externally without local confirmation.',
          lineCount: 2
        }
      }
      return {}
    })

    render(<LongTermProjectsPage />)
    const editBtn = await waitFor(() => {
      const btn = document.querySelector('[data-program-edit-rules="scope-ops"]')
      expect(btn).not.toBeNull()
      return btn as HTMLButtonElement
    })
    fireEvent.click(editBtn)

    await waitFor(() => {
      expect(callBotRpcMock).toHaveBeenCalledWith('local', 'memory.show', { scope: 'scope-ops' })
      expect(
        document.querySelector('[data-scope-rules-path="scopes/scope-ops/SCOPE.md"]')
      ).not.toBeNull()
    })
    fireEvent.click(document.querySelector('[data-scope-rules-open-editor]') as HTMLButtonElement)
    await waitFor(() => {
      expect(openFilePathMock).toHaveBeenCalledWith('/memory/scopes/scope-ops/SCOPE.md', 'local')
    })
  })

  it('M-06: BotItemsSection shows empty-filter notice (not All clear) for 0 project results and auto-resets archived program filter', async () => {
    const emptyGroups: BotItemGroups = {
      needs_you: [],
      working: [],
      waiting: [],
      planned: [],
      snoozed: [],
      stale: [],
      closed: []
    }
    const existingItem = makeBotItem('i-other', 'prog-other')
    const baseList: BotItemsShownList = {
      read: { items: [existingItem], closedTotal: 1, staleDays: 7 } as never,
      scoped: false,
      chatRead: null as never,
      items: [existingItem],
      shown: [],
      groups: emptyGroups,
      closedTotal: 0,
      loadMoreClosed: null,
      closedEnded: true,
      staleDays: 7
    }
    const bot = { id: 'bot-main', name: 'Main', hostId: 'local', paused: false } as Bot
    const onFilter = vi.fn()
    const onClearProgramFilter = vi.fn()

    render(
      <BotItemsSection
        bot={bot}
        list={baseList}
        seenEventId="e1"
        filter={BOT_ITEM_NO_FILTER}
        onFilter={onFilter}
        programFiltered
        onClearProgramFilter={onClearProgramFilter}
        now={1_700_000_000_000}
        focusUid={null}
        onOpen={vi.fn()}
        botRead={{ state: 'ready', retry: vi.fn() }}
        asks={{ needs: [], stoppedForSignIn: [], itemOf: () => null }}
        offline={false}
        focusFallback={{ current: null }}
      />
    )

    expect(document.querySelector('[data-bot-items-filtered-empty]')).not.toBeNull()
    expect(screen.queryByText('All clear')).toBeNull()
    fireEvent.click(document.querySelector('[data-bot-items-clear-filters]') as HTMLButtonElement)
    expect(onFilter).toHaveBeenCalledWith(BOT_ITEM_NO_FILTER)
    expect(onClearProgramFilter).toHaveBeenCalledTimes(1)

    // Archived project filter auto-resets back to 'all'
    callBotRpcMock.mockResolvedValue({
      programs: [
        makeProgram({
          manifest: { ...makeProgram().manifest, phase: 'archived' }
        })
      ],
      generatedAt: Date.now()
    })
    await refreshLongTermPrograms()

    const resetSpy = vi.fn()
    function FilterResetProbe(): React.JSX.Element {
      const { effectiveProgramFilter } = useProgramFilteredBotItemsList(
        baseList,
        'program:prog-ops' as BotItemsProgramFilter,
        resetSpy
      )
      return <span data-effective-filter={effectiveProgramFilter} />
    }
    render(<FilterResetProbe />)
    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalled()
      expect(document.querySelector('[data-effective-filter="all"]')).not.toBeNull()
    })
  })
})
