// @vitest-environment happy-dom

import React, { useMemo, useRef } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import * as botCatalog from '@/lib/bot-catalog'
import * as botHomeOpen from '@/lib/bot-home-open'
import * as windowOwnership from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BOT_SIDEBAR_PIN_DIVIDER_ID } from '../../../../shared/bots/bot-sidebar-pin'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BOT_FOLDER_KEY, notifyBotFolders } from './bot-folder-preference'
import * as botFolderStorage from './bot-folder-storage'
import { readFolderLayout, type FolderLayout } from './bot-sidebar-folders'
import { FolderMenuContext, MoveToBotFolder } from './BotFolderMenu'
import { BotSidebarDragFrame } from './BotSidebarDragFrame'
import {
  dropInBotFolders,
  resolveBotFolderDropTarget,
  type FolderDrag
} from './use-bot-folder-drag'
import { isFolderMembersFiltered, useBotSidebarList } from './use-bot-sidebar-list'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import { deleteConfirmedBot } from './use-delete-bot'
import { usePrimaryBotStartupLanding } from './use-primary-bot-startup-landing'

const uiSetMock = vi.fn().mockResolvedValue(undefined)

function makeEntry(id: string, name: string, createdAt: number) {
  const bot = makeTestBot({
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folderWorkspaceId: `home-${id}`,
    createdAt
  })
  return {
    kind: 'bot' as const,
    id: `local/${id}`,
    bot,
    home: makeFolderWorkspace({ id: `home-${id}`, folderPath: `/bots/${id}` })
  }
}

beforeEach(() => {
  uiSetMock.mockClear()
  localStorage.clear()
  document.body.removeAttribute('data-onboarding-overlay-open')
  document.body.removeAttribute('data-modal-overlay-open')
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async <T,>(_name: string, callback: () => T | Promise<T>): Promise<T> =>
        await callback()
    }
  })
  Reflect.set(window, 'api', {
    ui: { set: uiSetMock },
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing: false }),
      onChanged: () => () => {}
    },
    runtime: {
      call: vi.fn().mockResolvedValue({ ok: true, result: { bots: [] } })
    }
  })
  useAppStore.setState({
    primaryBotId: null,
    pinnedBotIds: [],
    folderWorkspaces: [],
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
  publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
  useAppStore.setState({ folderWorkspaces: [], pinnedBotIds: [], primaryBotId: null })
  localStorage.clear()
  Reflect.deleteProperty(window, 'api')
})

describe('M4+M6 sidebar integration: primary + pinned + folders', () => {
  it('renders Primary at #0, remaining Pinned at #1..k, a single divider, zero duplicates, and never mutates persisted pinnedBotIds', () => {
    const entries = [
      makeEntry('alpha', 'Alpha', 1000),
      makeEntry('beta', 'Beta', 2000),
      makeEntry('gamma', 'Gamma', 3000),
      makeEntry('delta', 'Delta', 4000)
    ]

    // 1. Unpinned bot (gamma) promoted to Primary while alpha & beta are pinned.
    useAppStore.setState({
      pinnedBotIds: ['local/alpha', 'local/beta'],
      primaryBotId: 'gamma'
    })
    const { result, rerender } = renderHook(() =>
      useBotSidebarList(entries, null, null, false, false)
    )

    expect(result.current.rows.map((row) => row.id)).toEqual([
      'local/gamma',
      'local/alpha',
      'local/beta',
      BOT_SIDEBAR_PIN_DIVIDER_ID,
      'local/delta'
    ])
    expect(result.current.rows.filter((row) => row.kind === 'pin-divider')).toHaveLength(1)
    expect(result.current.rows.filter((row) => row.id === 'local/gamma')).toHaveLength(1)
    expect(result.current.pinnedIdSet.has('local/gamma')).toBe(false)
    expect(result.current.topIdSet).toEqual(new Set(['local/gamma', 'local/alpha', 'local/beta']))
    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/alpha', 'local/beta'])

    // 2. Already-pinned bot (beta, middle slot) promoted to Primary: no duplicate row, persisted pinnedBotIds untouched.
    act(() => {
      useAppStore.setState({
        pinnedBotIds: ['local/alpha', 'local/beta', 'local/gamma'],
        primaryBotId: 'beta'
      })
    })
    rerender()

    expect(result.current.rows.map((row) => row.id)).toEqual([
      'local/beta',
      'local/alpha',
      'local/gamma',
      BOT_SIDEBAR_PIN_DIVIDER_ID,
      'local/delta'
    ])
    expect(result.current.rows.filter((row) => row.id === 'local/beta')).toHaveLength(1)
    expect(result.current.rows.filter((row) => row.kind === 'pin-divider')).toHaveLength(1)
    expect([...result.current.pinnedIdSet]).toEqual(['local/alpha', 'local/gamma'])
    expect(useAppStore.getState().pinnedBotIds).toEqual([
      'local/alpha',
      'local/beta',
      'local/gamma'
    ])

    // 3. Unsetting Primary seamlessly restores beta in its original pinned position.
    act(() => {
      useAppStore.setState({ primaryBotId: null })
    })
    rerender()
    expect(result.current.rows.map((row) => row.id)).toEqual([
      'local/alpha',
      'local/beta',
      'local/gamma',
      BOT_SIDEBAR_PIN_DIVIDER_ID,
      'local/delta'
    ])
    expect(useAppStore.getState().pinnedBotIds).toEqual([
      'local/alpha',
      'local/beta',
      'local/gamma'
    ])
  })

  it('reorders pinned bots without crossing #0 Primary, blocks folder-mode drops onto #0, and avoids false filtered state for topIdSet folders', async () => {
    const entries = [
      makeEntry('primary', 'Primary Bot', 1000),
      makeEntry('pin-1', 'Pin One', 2000),
      makeEntry('pin-2', 'Pin Two', 3000),
      makeEntry('free', 'Free Bot', 4000)
    ]

    const layout: FolderLayout = {
      folders: [
        {
          id: 'folder-top-only',
          name: 'Top Members',
          icon: 'Layers',
          folded: false,
          keys: ['local/primary', 'local/pin-1']
        },
        {
          id: 'folder-mixed',
          name: 'Mixed',
          icon: 'Layers',
          folded: false,
          keys: ['local/primary', 'local/free']
        }
      ],
      loose: []
    }
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    notifyBotFolders()

    // Case A: Unpinned Primary + two Pinned bots; folder-top-only has only topIdSet members.
    useAppStore.setState({
      primaryBotId: 'primary',
      pinnedBotIds: ['local/pin-1', 'local/pin-2']
    })

    const { result: listHook } = renderHook(() =>
      useBotSidebarList(entries, null, null, false, true)
    )
    expect(listHook.current.rows.map((row) => row.id)).toEqual([
      'local/primary',
      'local/pin-1',
      'local/pin-2',
      BOT_SIDEBAR_PIN_DIVIDER_ID,
      'folder:folder-top-only',
      'folder:folder-mixed',
      'local/free'
    ])
    // Folder whose members are all in topIdSet (Primary + Pinned) must NOT report filtered.
    expect(listHook.current.isFolderFiltered(['local/primary', 'local/pin-1'])).toBe(false)
    expect(
      isFolderMembersFiltered(
        ['local/primary', 'local/pin-1'],
        listHook.current.savedIds,
        listHook.current.topIdSet
      )
    ).toBe(false)

    // Pin reorder harness with Primary excluded from pinned drag domain.
    const folderDrag: FolderDrag = {
      layout,
      savedEntries: entries,
      selectedEntries: [],
      clearSelection: vi.fn()
    }

    function ReorderHarness() {
      const listRef = useRef<HTMLDivElement>(null)
      const drag = useBotSidebarReorder(entries, listRef, true, folderDrag, true, 'local/primary')
      return (
        <div ref={listRef} data-bot-sidebar-list="">
          {entries.map((entry, fallbackIndex) => {
            const isPrimary = entry.id === 'local/primary'
            const entryDrag = isPrimary ? undefined : drag.entryDragFor(entry.id, fallbackIndex)
            return (
              <BotSidebarDragFrame key={entry.id} id={entry.id} drag={entryDrag}>
                <div data-project-group-header-drag-handle="">{entry.id}</div>
              </BotSidebarDragFrame>
            )
          })}
        </div>
      )
    }

    const { container } = render(<ReorderHarness />)
    const listEl = container.querySelector<HTMLElement>('[data-bot-sidebar-list]')!
    const primaryEl = container.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/primary"]'
    )!
    const pin1El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/pin-1"]')!
    const pin2El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/pin-2"]')!

    const mockRect = (top: number, height: number): DOMRect => ({
      top,
      bottom: top + height,
      left: 0,
      right: 240,
      width: 240,
      height,
      x: 0,
      y: top,
      toJSON: () => ({})
    })
    vi.spyOn(primaryEl, 'getBoundingClientRect').mockReturnValue(mockRect(0, 40))
    vi.spyOn(pin1El, 'getBoundingClientRect').mockReturnValue(mockRect(40, 40))
    vi.spyOn(pin2El, 'getBoundingClientRect').mockReturnValue(mockRect(80, 40))

    // Dropping either a pinned bot or an unpinned bot onto #0 Primary is rejected and never moves into hidden folder.
    const pinnedSet = new Set(['local/pin-1', 'local/pin-2'])
    const elementFromPointSpy = vi.spyOn(document, 'elementFromPoint').mockReturnValue(primaryEl)
    const saveFoldersSpy = vi.spyOn(botFolderStorage, 'saveFolders')
    const pointer = new MouseEvent('pointerup', { clientX: 20, clientY: 10 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom PointerEvent extends MouseEvent and only clientX/clientY are read.
    const pointerEvent = pointer as PointerEvent

    expect(
      resolveBotFolderDropTarget(
        listEl,
        pointerEvent,
        'local/pin-1',
        true,
        pinnedSet,
        'local/primary'
      )
    ).toBeNull()
    expect(
      resolveBotFolderDropTarget(
        listEl,
        pointerEvent,
        'local/free',
        true,
        pinnedSet,
        'local/primary'
      )
    ).toBeNull()
    expect(
      resolveBotFolderDropTarget(
        listEl,
        pointerEvent,
        'local/free',
        false,
        pinnedSet,
        'local/primary'
      )
    ).toBeNull()

    dropInBotFolders(
      pointerEvent,
      'local/free',
      listEl,
      folderDrag,
      ['local/free'],
      true,
      { all: ['local/pin-1', 'local/pin-2'], visible: ['local/pin-1', 'local/pin-2'] },
      'local/primary'
    )
    expect(saveFoldersSpy).not.toHaveBeenCalled()
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([
      'local/primary',
      'local/pin-1'
    ])

    // Pin-to-pin drag reorders #1..#2 without ever writing unpinned Primary into pinnedBotIds.
    elementFromPointSpy.mockReturnValue(pin2El)
    const pin1Handle = pin1El.querySelector<HTMLElement>('[data-project-group-header-drag-handle]')!
    fireEvent.pointerDown(pin1Handle, { button: 0, pointerId: 1, clientX: 20, clientY: 50 })
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 20, clientY: 110 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 110 })

    await waitFor(() => {
      expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-2', 'local/pin-1'])
    })
    expect(useAppStore.getState().pinnedBotIds).not.toContain('local/primary')

    // MoveToBotFolder filters primaryKey before computing anyPinned.
    function FolderMenuHarness({ keys }: { keys: readonly string[] }) {
      const value = useMemo(() => ({ layout, edit: vi.fn(), move: vi.fn() }), [])
      return (
        <FolderMenuContext.Provider value={value}>
          <ContextMenu>
            <ContextMenuTrigger>menu-trigger</ContextMenuTrigger>
            <ContextMenuContent>
              <MoveToBotFolder keys={keys} />
            </ContextMenuContent>
          </ContextMenu>
        </FolderMenuContext.Provider>
      )
    }

    const { rerender: rerenderMenu } = render(<FolderMenuHarness keys={['local/primary']} />)
    fireEvent.contextMenu(screen.getByText('menu-trigger'))
    expect(screen.queryByText('Move to folder')).toBeNull()

    rerenderMenu(<FolderMenuHarness keys={['local/primary', 'local/pin-1']} />)
    fireEvent.contextMenu(screen.getByText('menu-trigger'))
    expect(screen.getByText('Move to folder')).not.toBeNull()
  })

  it('clears both primaryBotId and pinnedBotIds when deleting a dual-identity bot', async () => {
    const dualBot = makeTestBot({
      id: 'dual-bot',
      name: 'Dual Bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceId: 'home-dual-bot'
    })
    useAppStore.setState({
      primaryBotId: 'dual-bot',
      pinnedBotIds: ['local/dual-bot', 'local/other-pin']
    })
    vi.spyOn(botCatalog, 'deleteBot').mockResolvedValue(undefined)

    const deleted = await deleteConfirmedBot(dualBot)
    expect(deleted).toBe(true)
    expect(useAppStore.getState().primaryBotId).toBeNull()
    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/other-pin'])
    expect(uiSetMock).toHaveBeenCalledWith({ pinnedBotIds: ['local/other-pin'] })
    expect(uiSetMock).toHaveBeenCalledWith({ primaryBotId: null })
  })

  it('lands on the Primary bot once under React.StrictMode alongside pinnedBotIds and respects onboarding guards', () => {
    vi.useFakeTimers()
    const primary = makeTestBot({ id: 'alpha', name: 'Alpha', hostId: LOCAL_EXECUTION_HOST_ID })
    const pinned = makeTestBot({ id: 'beta', name: 'Beta', hostId: LOCAL_EXECUTION_HOST_ID })
    publishBots(
      [primary, pinned],
      { threadReplies: false, webhooks: undefined },
      LOCAL_EXECUTION_HOST_ID
    )
    useAppStore.setState({
      primaryBotId: 'alpha',
      pinnedBotIds: ['local/beta', 'local/alpha']
    })
    vi.spyOn(windowOwnership, 'isMainWindow').mockReturnValue(true)
    vi.spyOn(botCatalog, 'readBotsEnabled').mockReturnValue(true)
    const openSpy = vi.spyOn(botHomeOpen, 'openBotHomeTab').mockResolvedValue(true)

    // Onboarding overlay blocks cold-start landing even in StrictMode.
    document.body.setAttribute('data-onboarding-overlay-open', '')
    const blocked = renderHook(() => usePrimaryBotStartupLanding(), { wrapper: React.StrictMode })
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(openSpy).not.toHaveBeenCalled()
    blocked.unmount()
    document.body.removeAttribute('data-onboarding-overlay-open')

    // Without onboarding blockers, StrictMode double-invoke still lands exactly once after 100ms yield.
    const landed = renderHook(() => usePrimaryBotStartupLanding(), { wrapper: React.StrictMode })
    act(() => {
      vi.advanceTimersByTime(50)
    })
    expect(openSpy).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(60)
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }))
    landed.unmount()
  })
})
