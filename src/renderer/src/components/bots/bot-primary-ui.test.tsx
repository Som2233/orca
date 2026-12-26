// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import * as botCatalog from '@/lib/bot-catalog'
import * as botHomeOpen from '@/lib/bot-home-open'
import * as botThreadLifecycle from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import * as windowOwnership from '@/lib/workspace/ownership/window-ownership-client'
import * as sharedBotHosts from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { KEYBINDING_DEFINITIONS } from '../../../../shared/keybindings/definitions'
import { findKeybindingConflictsForDefinitions } from '../../../../shared/keybindings/formatting'
import { BotRow } from './BotRow'
import { BotGroupRow } from './BotGroupRow'
import { BotFolderRow } from './BotFolderRow'
import { BOT_FOLDER_KEY, notifyBotFolders } from './bot-folder-preference'
import * as botFolderStorage from './bot-folder-storage'
import { dropInBotFolders, resolveBotFolderDropTarget } from './use-bot-folder-drag'
import { isFolderMembersFiltered, useBotSidebarList } from './use-bot-sidebar-list'
import { deleteConfirmedBot } from './use-delete-bot'
import { usePrimaryBotStartupLanding } from './use-primary-bot-startup-landing'
import { openPrimaryBotHomeFromShortcut } from './BotPrimaryControls'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'

const uiSetMock = vi.fn().mockResolvedValue(undefined)

function installMockWindowApi(): void {
  Reflect.set(window, 'api', {
    ui: {
      set: uiSetMock
    },
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing: false }),
      onChanged: () => () => {}
    },
    runtime: {
      call: vi.fn().mockResolvedValue({ ok: true, result: { bots: [] } })
    }
  })
}

const makeGroup = (id: string, name: string): BotGroup => ({
  id,
  name,
  hostId: LOCAL_EXECUTION_HOST_ID,
  revision: 1,
  createdAt: 100,
  folder: id,
  folderWorkspaceId: `fw-group-${id}`,
  replyMode: { kind: 'mentions' },
  members: []
})

const makeSharedHostView = (environmentId: string, botId: string) => ({
  environmentId,
  shareId: 'share-1',
  botId,
  botName: 'Shared Bot',
  ownerName: 'Teammate',
  link: 'live' as const,
  holds: false,
  held: []
})

beforeEach(() => {
  uiSetMock.mockClear()
  installMockWindowApi()
  localStorage.clear()
  document.body.removeAttribute('data-onboarding-overlay-open')
  document.body.removeAttribute('data-modal-overlay-open')
  useAppStore.setState({
    primaryBotId: null,
    activeView: 'terminal',
    activeModal: 'none',
    activeWorktreeId: null,
    activeWorkspaceKey: null,
    floatingWorkspacePanelOpen: false,
    persistedUIReady: true,
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    orcaProfileAuthStatus: null,
    botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual', hideSleepingBots: false }
  })
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
})

afterEach(() => {
  cleanup()
  document.body.removeAttribute('data-onboarding-overlay-open')
  document.body.removeAttribute('data-modal-overlay-open')
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  Reflect.deleteProperty(window, 'api')
})

describe('Primary bot badge and context menus', () => {
  it('renders no badge in zero-state and toggles primary status via BotRow context menu', () => {
    const bot = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    const home = makeFolderWorkspace({ id: bot.folderWorkspaceId, folderPath: '/bots/alpha' })

    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotRow bot={bot} home={home} isActive={false} onOpen={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )

    expect(document.querySelector('[data-bot-primary-badge]')).toBeNull()
    const initialSurface = document.querySelector('[data-worktree-card-surface="true"]')
    expect(initialSurface?.getAttribute('data-primary-bot')).toBeNull()
    expect(initialSurface?.className).not.toContain('py-2')
    expect(initialSurface?.querySelector('.size-8')).not.toBeNull()
    expect(initialSurface?.querySelector('.size-11')).toBeNull()
    expect(initialSurface?.querySelector('.ring-status-warning\\/50')).toBeNull()

    fireEvent.contextMenu(screen.getByText('Alpha'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set as Primary Bot' }))

    expect(useAppStore.getState().primaryBotId).toBe('alpha')
    expect(uiSetMock).toHaveBeenCalledWith({ primaryBotId: 'alpha' })
    expect(document.querySelector('[data-bot-primary-badge]')).not.toBeNull()
    const primarySurface = document.querySelector('[data-worktree-card-surface="true"]')
    expect(primarySurface?.getAttribute('data-primary-bot')).toBe('true')
    expect(primarySurface?.className).toContain('py-2')
    expect(primarySurface?.className).toContain('mb-1.5')
    expect(primarySurface?.querySelector('.size-11')).not.toBeNull()
    expect(primarySurface?.querySelector('.ring-status-warning\\/50')).not.toBeNull()
    expect(screen.getByText('Alpha').className).toContain('font-semibold')
    expect(screen.getByText('Alpha').className).toContain('text-sm')

    fireEvent.contextMenu(screen.getByText('Alpha'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unset Primary Bot' }))

    expect(useAppStore.getState().primaryBotId).toBeNull()
    expect(uiSetMock).toHaveBeenCalledWith({ primaryBotId: null })
    expect(document.querySelector('[data-bot-primary-badge]')).toBeNull()
    const unsetSurface = document.querySelector('[data-worktree-card-surface="true"]')
    expect(unsetSurface?.getAttribute('data-primary-bot')).toBeNull()
    expect(unsetSurface?.querySelector('.size-8')).not.toBeNull()
    expect(unsetSurface?.querySelector('.size-11')).toBeNull()
  })

  it('excludes BotGroup rows and shared external bots from primary bot menu items', () => {
    const group = makeGroup('grp-1', 'Council')
    const groupHome = makeFolderWorkspace({ id: group.folderWorkspaceId, folderPath: '/groups/1' })

    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotGroupRow
            group={group}
            home={groupHome}
            members={[]}
            isActive={false}
            onOpen={() => {}}
            onManageMembers={() => {}}
            onDelete={() => {}}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )

    fireEvent.contextMenu(screen.getByText('Council'))
    expect(screen.queryByRole('menuitem', { name: 'Set as Primary Bot' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Unset Primary Bot' })).toBeNull()

    cleanup()

    vi.spyOn(sharedBotHosts, 'useSharedBotHostOf').mockReturnValue(
      makeSharedHostView('env-teammate', 'shared-1')
    )

    const sharedBot = stampBotHost(
      toRuntimeExecutionHostId('env-teammate'),
      makeTestBot({
        id: 'shared-1',
        name: 'Shared Bot'
      })
    )
    const sharedHome = makeFolderWorkspace({
      id: sharedBot.folderWorkspaceId,
      folderPath: '/bots/shared-1'
    })

    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotRow bot={sharedBot} home={sharedHome} isActive={false} onOpen={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )

    fireEvent.contextMenu(screen.getByText('Shared Bot'))
    expect(screen.queryByRole('menuitem', { name: 'Set as Primary Bot' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Unset Primary Bot' })).toBeNull()
  })
})

describe('Primary bot sidebar slot-0 ordering, hideSleeping exemption, folder isolation, and dirty ID guards', () => {
  it('keeps primary bot at slot 0, exempts it from hideSleepingBots, avoids false filtered banner, and restores original folder on unset', () => {
    const alpha = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    const beta = makeTestBot({
      id: 'beta',
      name: 'Beta',
      hostId: LOCAL_EXECUTION_HOST_ID,
      paused: true
    })
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/alpha',
        bot: alpha,
        home: makeFolderWorkspace({ id: alpha.folderWorkspaceId })
      },
      {
        kind: 'bot' as const,
        id: 'local/beta',
        bot: beta,
        home: makeFolderWorkspace({ id: beta.folderWorkspaceId })
      }
    ]

    // Place beta as the sole member of folder-1 in persisted folder storage.
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          {
            id: 'folder-1',
            name: 'Team',
            icon: 'Layers',
            folded: false,
            keys: ['local/beta']
          }
        ],
        loose: ['local/alpha']
      })
    )
    notifyBotFolders()

    useAppStore.setState({
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual', hideSleepingBots: true },
      primaryBotId: null
    })

    const { result, rerender } = renderHook(() =>
      useBotSidebarList(entries, null, null, false, true)
    )

    // With hideSleepingBots enabled and no primary bot, paused idle beta is hidden.
    expect(result.current.entries.map((entry) => entry.id)).not.toContain('local/beta')

    // Setting beta as primary lifts it to slot 0, exempts it from hideSleepingBots, and keeps it out of folder rows.
    act(() => {
      useAppStore.setState({ primaryBotId: 'beta' })
    })
    rerender()

    expect(result.current.rows[0]?.id).toBe('local/beta')
    expect(result.current.rows.filter((row) => row.id === 'local/beta')).toHaveLength(1)
    const folderRow = result.current.rows.find((row) => row.kind === 'folder')
    expect(folderRow && folderRow.kind === 'folder' ? folderRow.members : []).toHaveLength(0)

    // Expanding a single-member folder whose sole bot was promoted to Primary must not show the filtered-out hint.
    expect(folderRow?.kind).toBe('folder')
    if (folderRow && folderRow.kind === 'folder') {
      const filtered = isFolderMembersFiltered(
        folderRow.folder.keys,
        result.current.savedIds,
        result.current.primaryEntryKey
      )
      expect(filtered).toBe(false)
      const folderRender = render(
        <BotFolderRow
          row={folderRow}
          permissions={new Map()}
          onReview={() => {}}
          dragging={false}
          filtered={filtered}
          showFilterHint
        />
      )
      expect(screen.queryByText('No bots match these filters.')).toBeNull()
      expect(screen.getByRole('button', { name: 'Add bots or group chats' })).not.toBeNull()
      folderRender.unmount()
    }

    // Unsetting primary returns beta to its original folder when sleeping filter is off.
    act(() => {
      useAppStore.setState({
        primaryBotId: null,
        botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual', hideSleepingBots: false }
      })
    })
    rerender()

    const restoredFolder = result.current.rows.find((row) => row.kind === 'folder')
    expect(
      restoredFolder && restoredFolder.kind === 'folder'
        ? restoredFolder.members.map((member) => member.id)
        : []
    ).toEqual(['local/beta'])
  })

  it('ignores dirty persisted primaryBotId pointing to a BotGroup or an external shared bot', () => {
    const alpha = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    const council = makeGroup('grp-1', 'Council')
    const sharedHostId = toRuntimeExecutionHostId('env-teammate')
    const sharedBot = stampBotHost(sharedHostId, makeTestBot({ id: 'shared-1', name: 'Shared' }))

    vi.spyOn(sharedBotHosts, 'sharedBotHostOf').mockImplementation((hostId) =>
      hostId === sharedHostId ? makeSharedHostView('env-teammate', 'shared-1') : null
    )

    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/alpha',
        bot: alpha,
        home: makeFolderWorkspace({ id: alpha.folderWorkspaceId })
      },
      {
        kind: 'group' as const,
        id: 'local/grp-1',
        group: council,
        home: makeFolderWorkspace({ id: council.folderWorkspaceId })
      },
      {
        kind: 'bot' as const,
        id: `${sharedHostId}/shared-1`,
        bot: sharedBot,
        home: makeFolderWorkspace({ id: sharedBot.folderWorkspaceId })
      }
    ]

    useAppStore.setState({ primaryBotId: 'grp-1' })
    const { result, rerender } = renderHook(() =>
      useBotSidebarList(entries, null, null, false, false)
    )
    expect(result.current.primaryEntryKey).toBeNull()
    expect(result.current.rows[0]?.id).toBe('local/alpha')

    act(() => {
      useAppStore.setState({ primaryBotId: `${sharedHostId}/shared-1` })
    })
    rerender()
    expect(result.current.primaryEntryKey).toBeNull()
    expect(result.current.rows[0]?.id).toBe('local/alpha')
  })
})

describe('Primary bot folder-mode drag & drop exclusion', () => {
  it('rejects primary row in both resolveBotFolderDropTarget and dropInBotFolders', () => {
    const list = document.createElement('div')
    const primaryEl = document.createElement('div')
    primaryEl.dataset.botSidebarEntry = 'local/alpha'
    const normalEl = document.createElement('div')
    normalEl.dataset.botSidebarEntry = 'local/gamma'
    list.append(primaryEl, normalEl)
    document.body.append(list)

    const pointer = new MouseEvent('pointerup', { clientX: 20, clientY: 10 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom PointerEvent extends MouseEvent and only clientX/clientY are read by resolveBotFolderDropTarget.
    const pointerEvent = pointer as PointerEvent

    const elementFromPointSpy = vi.spyOn(document, 'elementFromPoint').mockReturnValue(primaryEl)
    const saveFoldersSpy = vi.spyOn(botFolderStorage, 'saveFolders').mockResolvedValue(true)

    expect(
      resolveBotFolderDropTarget(list, pointerEvent, 'local/beta', true, 'local/alpha')
    ).toBeNull()
    expect(
      resolveBotFolderDropTarget(list, pointerEvent, 'local/beta', false, 'local/alpha')
    ).toBeNull()

    const drag = {
      layout: {
        folders: [
          {
            id: 'folder-1',
            name: 'Team',
            icon: 'Layers',
            folded: false,
            keys: ['local/alpha']
          }
        ],
        loose: ['local/beta', 'local/gamma']
      },
      order: ['local/alpha', 'local/beta', 'local/gamma'],
      visibleEntries: [],
      selectedEntries: [],
      clearSelection: vi.fn()
    }
    dropInBotFolders(
      pointerEvent,
      'local/beta',
      list,
      drag,
      ['local/beta'],
      true,
      true,
      [],
      'local/alpha'
    )
    expect(saveFoldersSpy).not.toHaveBeenCalled()

    // Non-primary sibling row still resolves normally.
    elementFromPointSpy.mockReturnValue(normalEl)
    expect(
      resolveBotFolderDropTarget(list, pointerEvent, 'local/beta', true, 'local/alpha')
    ).toMatchObject({
      element: normalEl,
      relativeTo: 'local/gamma'
    })

    list.remove()
  })
})

describe('Primary bot deletion cleanup', () => {
  it('clears primaryBotId in frontend deleteConfirmedBot when the deleted bot matches', async () => {
    const bot = makeTestBot({ id: 'bot-del-2', hostId: LOCAL_EXECUTION_HOST_ID })
    useAppStore.setState({ primaryBotId: 'bot-del-2' })
    vi.spyOn(botCatalog, 'deleteBot').mockResolvedValue(undefined)

    const ok = await deleteConfirmedBot(bot)
    expect(ok).toBe(true)
    expect(useAppStore.getState().primaryBotId).toBeNull()
    expect(uiSetMock).toHaveBeenCalledWith({ primaryBotId: null })
  })
})

describe('Primary bot cold-start landing guards', () => {
  it('waits the 100ms yield window and lands once even under React.StrictMode double-invoke', () => {
    vi.useFakeTimers()
    const primary = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    publishBots([primary], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({ primaryBotId: 'alpha' })

    vi.spyOn(windowOwnership, 'isMainWindow').mockReturnValue(true)
    vi.spyOn(botCatalog, 'readBotsEnabled').mockReturnValue(true)
    const openSpy = vi.spyOn(botHomeOpen, 'openBotHomeTab').mockResolvedValue(true)

    renderHook(() => usePrimaryBotStartupLanding(), { wrapper: React.StrictMode })

    // Must not fire before the 100ms silent yield window elapses.
    act(() => {
      vi.advanceTimersByTime(50)
    })
    expect(openSpy).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(60)
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }))
  })

  it('cancels cold-start landing when preempted during the 100ms yield window or blocked by real onboarding markers', () => {
    vi.useFakeTimers()
    const primary = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    publishBots([primary], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({ primaryBotId: 'alpha' })

    vi.spyOn(windowOwnership, 'isMainWindow').mockReturnValue(true)
    vi.spyOn(botCatalog, 'readBotsEnabled').mockReturnValue(true)
    const openSpy = vi.spyOn(botHomeOpen, 'openBotHomeTab').mockResolvedValue(true)

    // Preempted mid-yield (at 50ms) by user opening a modal.
    const hPreempt = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(50)
      useAppStore.setState({ activeModal: 'quick-open' })
      vi.advanceTimersByTime(100)
    })
    expect(openSpy).not.toHaveBeenCalled()
    hPreempt.unmount()

    // Reset modal, test body[data-onboarding-overlay-open]
    useAppStore.setState({ activeModal: 'none' })
    document.body.setAttribute('data-onboarding-overlay-open', '')
    const hBodyOnboarding = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    hBodyOnboarding.unmount()
    document.body.removeAttribute('data-onboarding-overlay-open')

    // Test body[data-modal-overlay-open]
    document.body.setAttribute('data-modal-overlay-open', '')
    const hBodyModal = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    hBodyModal.unmount()
    document.body.removeAttribute('data-modal-overlay-open')

    // Test [data-onboarding-overlay] element
    const overlay = document.createElement('div')
    overlay.setAttribute('data-onboarding-overlay', '')
    document.body.append(overlay)
    const hElOnboarding = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    hElOnboarding.unmount()
    overlay.remove()

    // Test [data-onboarding-modal] element
    const modal = document.createElement('div')
    modal.setAttribute('data-onboarding-modal', '')
    document.body.append(modal)
    const hElModal = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    hElModal.unmount()
    modal.remove()
  })

  it('skips auto-landing on secondary windows, non-terminal views, open modals, deep-link preemption, offline hosts, or shared bots', () => {
    vi.useFakeTimers()
    const primary = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    publishBots([primary], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({ primaryBotId: 'alpha' })
    vi.spyOn(botCatalog, 'readBotsEnabled').mockReturnValue(true)
    const openSpy = vi.spyOn(botHomeOpen, 'openBotHomeTab').mockResolvedValue(true)

    // Secondary window
    vi.spyOn(windowOwnership, 'isMainWindow').mockReturnValue(false)
    const h1 = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    h1.unmount()

    // Settings view
    vi.spyOn(windowOwnership, 'isMainWindow').mockReturnValue(true)
    useAppStore.setState({ activeView: 'settings', activeModal: 'none' })
    const h2 = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    h2.unmount()

    // Active modal
    useAppStore.setState({ activeView: 'terminal', activeModal: 'quick-open' })
    const h3 = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    h3.unmount()

    // Deep link preemption before 100ms yield timer fires
    useAppStore.setState({ activeView: 'terminal', activeModal: 'none' })
    let rev = 1
    vi.spyOn(botThreadLifecycle, 'botThreadOpenRevision').mockImplementation(() => rev)
    const h4 = renderHook(() => usePrimaryBotStartupLanding())
    rev = 2
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    h4.unmount()

    // Host offline silently skips
    vi.spyOn(botThreadLifecycle, 'botThreadOpenRevision').mockReturnValue(1)
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'offline' }],
      updateNeeded: []
    })
    const h5 = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    h5.unmount()

    // Dirty shared bot ID silently skips
    const sharedHostId = toRuntimeExecutionHostId('env-teammate')
    const sharedBot = stampBotHost(sharedHostId, makeTestBot({ id: 'shared-1', name: 'Shared' }))
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: sharedHostId, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([sharedBot], { threadReplies: false, webhooks: undefined }, sharedHostId)
    vi.spyOn(sharedBotHosts, 'sharedBotHostOf').mockImplementation((hostId) =>
      hostId === sharedHostId ? makeSharedHostView('env-teammate', 'shared-1') : null
    )
    useAppStore.setState({ primaryBotId: `${sharedHostId}/shared-1` })
    const h6 = renderHook(() => usePrimaryBotStartupLanding())
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    h6.unmount()
  })
})

describe('Primary bot shortcut and keybinding conflict check', () => {
  it('passes through when primaryBotId is null, ignores shared bots, and opens home when configured', () => {
    const primary = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    const sharedHostId = toRuntimeExecutionHostId('env-teammate')
    const sharedBot = stampBotHost(sharedHostId, makeTestBot({ id: 'shared-1', name: 'Shared' }))
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: sharedHostId, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([primary], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
    publishBots([sharedBot], { threadReplies: false, webhooks: undefined }, sharedHostId)
    vi.spyOn(sharedBotHosts, 'sharedBotHostOf').mockImplementation((hostId) =>
      hostId === sharedHostId ? makeSharedHostView('env-teammate', 'shared-1') : null
    )
    vi.spyOn(botCatalog, 'readBotsEnabled').mockReturnValue(true)
    const openSpy = vi.spyOn(botHomeOpen, 'openBotHomeTab').mockResolvedValue(true)

    useAppStore.setState({ primaryBotId: null })
    expect(openPrimaryBotHomeFromShortcut()).toBe(false)
    expect(openSpy).not.toHaveBeenCalled()

    // Dirty shared bot ID must not open a shared bot via shortcut.
    useAppStore.setState({ primaryBotId: `${sharedHostId}/shared-1` })
    expect(openPrimaryBotHomeFromShortcut()).toBe(true)
    expect(openSpy).not.toHaveBeenCalled()

    useAppStore.setState({ primaryBotId: 'alpha' })
    expect(openPrimaryBotHomeFromShortcut()).toBe(true)
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('has zero default keybinding conflicts on win32, linux, and darwin', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      const conflicts = findKeybindingConflictsForDefinitions(KEYBINDING_DEFINITIONS, platform)
      const primaryConflicts = conflicts.filter((conflict) =>
        conflict.actionIds.includes('bot.primary.openHome')
      )
      expect(primaryConflicts).toEqual([])
    }
  })
})
