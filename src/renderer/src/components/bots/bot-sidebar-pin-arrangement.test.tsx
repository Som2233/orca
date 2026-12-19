// @vitest-environment happy-dom

import { useContext, useRef, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { hydrateBotSidebarState } from '@/store/slices/ui/ui-slice-bot-sidebar-hydration'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarSortBy
} from '../../../../shared/bots/bot-sidebar-view'
import {
  BOT_SIDEBAR_PIN_DIVIDER_ID,
  BOT_SIDEBAR_PINNED_DRAG_BUCKET
} from '../../../../shared/bots/bot-sidebar-pin'
import { getDefaultSettings, getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { readFolderLayout, type FolderLayout } from './bot-sidebar-folders'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { FolderMenuContext } from './BotFolderMenu'
import { BotFolderProvider } from './BotFolderProvider'
import { BotSidebarDragFrame } from './BotSidebarDragFrame'
import { BotSidebarPinSlot } from './BotSidebarPinControls'
import { SidebarBotsSectionContent } from './SidebarBotsSectionContent'
import { dropInBotFolders, type FolderDrag } from './use-bot-folder-drag'
import { useBotSidebarArrangement, type BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'
import { useBotSidebarList } from './use-bot-sidebar-list'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'

const declineConfirmation = async (): Promise<boolean> => false

const makeGroup = (id: string, name: string, createdAt: number): BotGroup => ({
  id,
  name,
  hostId: 'local',
  revision: 1,
  createdAt,
  folder: id,
  folderWorkspaceId: `home-${id}`,
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'bot-a', sessionId: `room-${id}` }]
})

describe('bot sidebar pinning integration with arrangement, folders, controls, and UI store', () => {
  const uiSet = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    localStorage.clear()
    uiSet.mockClear()
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async <T,>(_name: string, callback: () => T | Promise<T>): Promise<T> =>
          await callback()
      }
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...window.api,
        runtime: {
          ...window.api?.runtime,
          call: vi.fn().mockImplementation(() => new Promise(() => {}))
        },
        ui: {
          ...window.api?.ui,
          set: uiSet
        }
      }
    })
    useAppStore.setState({
      botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
      pinnedBotIds: []
    })
  })

  afterEach(() => {
    cleanup()
    publishBots([])
    useAppStore.setState({ folderWorkspaces: [], pinnedBotIds: [] })
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('keeps pinned bots and groups on top across all sort modes and restores upstream order when unpinned', () => {
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/bot-alpha',
        bot: makeTestBot({ id: 'bot-alpha', name: 'Alpha', hostId: 'local', createdAt: 1000 }),
        home: makeFolderWorkspace({ id: 'home-alpha' })
      },
      {
        kind: 'bot' as const,
        id: 'local/bot-charlie',
        bot: makeTestBot({ id: 'bot-charlie', name: 'Charlie', hostId: 'local', createdAt: 3000 }),
        home: makeFolderWorkspace({ id: 'home-charlie', isUnread: true })
      },
      {
        kind: 'group' as const,
        id: 'local/group-beta',
        group: makeGroup('group-beta', 'Beta Team', 2000),
        home: makeFolderWorkspace({ id: 'home-beta' })
      }
    ]
    const quiet: BotHomeWorkersEntry = { own: 'inactive', workers: [], workerStatuses: [] }
    const homeWorkers = entries.map(() => quiet)
    const { result, rerender } = renderHook(() =>
      useBotSidebarArrangement(entries, homeWorkers, new Set(), new Map())
    )

    // Zero-state matches upstream Manual order.
    expect(result.current.map(({ id }) => id)).toEqual([
      'local/bot-alpha',
      'local/bot-charlie',
      'local/group-beta'
    ])

    // Pin group first, then Alpha -> pinned order is [group-beta, bot-alpha].
    act(() => {
      useAppStore.getState().togglePinnedBotId('local/group-beta')
      useAppStore.getState().togglePinnedBotId('local/bot-alpha')
    })
    expect(uiSet).toHaveBeenLastCalledWith({
      pinnedBotIds: ['local/group-beta', 'local/bot-alpha']
    })

    const modes: BotSidebarSortBy[] = ['manual', 'smart', 'recent', 'name']
    for (const sortBy of modes) {
      act(() => {
        useAppStore.setState({
          botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy }
        })
      })
      rerender()
      expect(result.current.map(({ id }) => id)).toEqual([
        'local/group-beta',
        'local/bot-alpha',
        'local/bot-charlie'
      ])
    }

    // Unpinning both restores Name sort order (Alpha, Beta Team, Charlie).
    act(() => {
      useAppStore.getState().setPinnedBotIds([])
    })
    expect(result.current.map(({ id }) => id)).toEqual([
      'local/bot-alpha',
      'local/group-beta',
      'local/bot-charlie'
    ])
  })

  it('hydrates pinnedBotIds with safe fallback and deduplication', () => {
    const base = getDefaultUIState()
    expect(hydrateBotSidebarState(base, {}).pinnedBotIds).toEqual([])
    expect(
      hydrateBotSidebarState(
        {
          ...base,
          pinnedBotIds: ['local/bot-1', 'local/bot-2', 'local/bot-1', '   ']
        },
        {}
      ).pinnedBotIds
    ).toEqual(['local/bot-1', 'local/bot-2'])
  })

  it('orders pinned bots, pin divider, folders, and ungrouped bots and prevents false folder state on pinned entries', async () => {
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/bot-a',
        bot: makeTestBot({ id: 'bot-a', name: 'Alpha', hostId: 'local', createdAt: 1000 }),
        home: makeFolderWorkspace({ id: 'home-a' })
      },
      {
        kind: 'bot' as const,
        id: 'local/bot-b',
        bot: makeTestBot({ id: 'bot-b', name: 'Beta', hostId: 'local', createdAt: 2000 }),
        home: makeFolderWorkspace({ id: 'home-b' })
      },
      {
        kind: 'bot' as const,
        id: 'local/bot-c',
        bot: makeTestBot({ id: 'bot-c', name: 'Charlie', hostId: 'local', createdAt: 3000 }),
        home: makeFolderWorkspace({ id: 'home-c' })
      }
    ]
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          {
            id: 'folder-pinned-only',
            name: 'Solo',
            icon: 'Layers',
            folded: false,
            keys: ['local/bot-a']
          },
          {
            id: 'folder-other',
            name: 'Other',
            icon: 'Layers',
            folded: false,
            keys: ['local/bot-b']
          }
        ],
        loose: []
      })
    )
    useAppStore.setState({ pinnedBotIds: ['local/bot-a'] })

    const { result } = renderHook(() => useBotSidebarList(entries, null, null, false, true))

    // Visual order aligns with upstream arrangeFolders: Pinned -> Divider -> Folders -> Ungrouped Bots.
    expect(result.current.pinnedIdSet.has('local/bot-a')).toBe(true)
    expect(result.current.rows.map((row) => row.id)).toEqual([
      'local/bot-a',
      BOT_SIDEBAR_PIN_DIVIDER_ID,
      'folder:folder-pinned-only',
      'folder:folder-other',
      'local/bot-b',
      'local/bot-c'
    ])
    // Pinned entry does not get folder indentation; unpinned member inside folder-other does.
    expect(
      !result.current.pinnedIdSet.has('local/bot-a') &&
        Boolean(result.current.grouped?.byKey.has('local/bot-a'))
    ).toBe(false)
    expect(
      !result.current.pinnedIdSet.has('local/bot-b') &&
        Boolean(result.current.grouped?.byKey.has('local/bot-b'))
    ).toBe(true)
    // Folder whose only member is pinned does not report filter-mismatch.
    const soloFolder = result.current.layout.folders.find((f) => f.id === 'folder-pinned-only')!
    expect(
      soloFolder.keys.some(
        (key) => result.current.savedIds.has(key) && !result.current.pinnedIdSet.has(key)
      )
    ).toBe(false)

    // Moving a pinned bot into a folder via BotFolderProvider automatically unpins it.
    let capturedMove: ((keys: readonly string[], id: string | null) => void) | undefined
    function MoveCapture() {
      const ctx = useContext(FolderMenuContext)
      capturedMove = ctx?.move
      return null
    }
    const listRef: { current: HTMLDivElement | null } = { current: null }
    render(
      <BotFolderProvider
        enabled
        layout={result.current.layout}
        savedEntries={entries}
        selectionForEntry={() => ({
          isMultiSelected: false,
          isBatchSelection: false,
          onSelectionGesture: () => false,
          onContextMenuSelect: () => [],
          onClearSelection: () => {}
        })}
        listRef={listRef}
        endForReveal={() => {}}
      >
        <MoveCapture />
      </BotFolderProvider>
    )

    act(() => {
      capturedMove?.(['local/bot-a'], 'folder-other')
    })

    await waitFor(() => {
      expect(useAppStore.getState().pinnedBotIds).toEqual([])
    })
  })

  it('isolates BotSidebarPinSlot pointer, click, and keyboard events from parent row selection', () => {
    const onRowClick = vi.fn()
    const onRowPointerDown = vi.fn()
    const onRowKeyDown = vi.fn()

    const { getByRole } = render(
      <TooltipProvider>
        <div onClick={onRowClick} onPointerDown={onRowPointerDown} onKeyDown={onRowKeyDown}>
          <BotSidebarPinSlot entryKey="local/bot-alpha" trailing={<span>2m</span>} />
        </div>
      </TooltipProvider>
    )

    const button = getByRole('button', { name: 'Pin to top' })
    fireEvent.pointerDown(button)
    fireEvent.click(button)
    fireEvent.keyDown(button, { key: 'Enter' })

    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/bot-alpha'])
    expect(onRowPointerDown).not.toHaveBeenCalled()
    expect(onRowClick).not.toHaveBeenCalled()
    expect(onRowKeyDown).not.toHaveBeenCalled()

    // Clicking again unpins cleanly without triggering parent handlers.
    fireEvent.click(getByRole('button', { name: 'Unpin' }))
    expect(useAppStore.getState().pinnedBotIds).toEqual([])
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('reorders pinned entries in non-manual sort modes while blocking unpinned reorder', async () => {
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/pin-1',
        bot: makeTestBot({ id: 'pin-1', name: 'Pin One', hostId: 'local', createdAt: 1000 }),
        home: makeFolderWorkspace({ id: 'home-pin-1' })
      },
      {
        kind: 'bot' as const,
        id: 'local/pin-2',
        bot: makeTestBot({ id: 'pin-2', name: 'Pin Two', hostId: 'local', createdAt: 2000 }),
        home: makeFolderWorkspace({ id: 'home-pin-2' })
      },
      {
        kind: 'bot' as const,
        id: 'local/unpinned-1',
        bot: makeTestBot({ id: 'unpinned-1', name: 'Free One', hostId: 'local', createdAt: 3000 }),
        home: makeFolderWorkspace({ id: 'home-free-1' })
      }
    ]
    useAppStore.setState({
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
      pinnedBotIds: ['local/pin-1', 'local/pin-2']
    })

    function ReorderHarness() {
      const listRef = useRef<HTMLDivElement>(null)
      const drag = useBotSidebarReorder(entries, listRef, false, undefined, true)
      return (
        <div ref={listRef} data-bot-sidebar-list="">
          {entries.map((entry, fallbackIndex) => {
            const slot = drag.dragSlotById.get(entry.id)
            return (
              <BotSidebarDragFrame
                key={entry.id}
                id={entry.id}
                drag={{
                  index: slot?.index ?? fallbackIndex,
                  bucketKey: slot?.bucketKey,
                  dragging: drag.state.draggingGroupId === entry.id,
                  settling: drag.state.draggingGroupId !== null,
                  offset: drag.offsets?.get(entry.id) ?? 0,
                  onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                }}
              >
                <div data-project-group-header-drag-handle="">{entry.id}</div>
              </BotSidebarDragFrame>
            )
          })}
        </div>
      )
    }

    const { container } = render(<ReorderHarness />)
    const listEl = container.querySelector<HTMLElement>('[data-bot-sidebar-list]')!
    Object.defineProperty(listEl, 'scrollHeight', { configurable: true, value: 200 })
    vi.spyOn(listEl, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 200,
      left: 0,
      right: 240,
      width: 240,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    const pin1El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/pin-1"]')!
    const pin2El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/pin-2"]')!
    const freeEl = container.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/unpinned-1"]'
    )!
    expect(pin1El.getAttribute('data-project-group-header-bucket')).toBe(
      BOT_SIDEBAR_PINNED_DRAG_BUCKET
    )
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
    vi.spyOn(pin1El, 'getBoundingClientRect').mockReturnValue(mockRect(0, 40))
    vi.spyOn(pin2El, 'getBoundingClientRect').mockReturnValue(mockRect(40, 40))
    vi.spyOn(freeEl, 'getBoundingClientRect').mockReturnValue(mockRect(90, 40))

    // Drag pin-1 below pin-2 in non-manual ("name") sort mode -> persists reordered pinnedBotIds.
    const pin1Handle = pin1El.querySelector<HTMLElement>('[data-project-group-header-drag-handle]')!
    fireEvent.pointerDown(pin1Handle, { button: 0, pointerId: 1, clientX: 20, clientY: 10 })
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 20, clientY: 75 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 75 })

    await waitFor(() => {
      expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-2', 'local/pin-1'])
    })

    // Attempting to drag unpinned entry in non-manual mode does not disturb pinnedBotIds.
    const freeHandle = freeEl.querySelector<HTMLElement>('[data-project-group-header-drag-handle]')!
    fireEvent.pointerDown(freeHandle, { button: 0, pointerId: 2, clientX: 20, clientY: 100 })
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientX: 20, clientY: 10 })
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 20, clientY: 10 })

    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-2', 'local/pin-1'])

    // Store unpinBotIds cleans up deleted entries cleanly.
    act(() => {
      useAppStore.getState().unpinBotIds(['local/pin-2'])
    })
    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-1'])
  })

  it('filters pinned bots out of multi-select batch drags into folders and keeps pinned drags single-item', async () => {
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/pin-1',
        bot: makeTestBot({ id: 'pin-1', name: 'Pin One', hostId: 'local', createdAt: 1000 }),
        home: makeFolderWorkspace({ id: 'home-pin-1' })
      },
      {
        kind: 'bot' as const,
        id: 'local/pin-2',
        bot: makeTestBot({ id: 'pin-2', name: 'Pin Two', hostId: 'local', createdAt: 1500 }),
        home: makeFolderWorkspace({ id: 'home-pin-2' })
      },
      {
        kind: 'bot' as const,
        id: 'local/u-1',
        bot: makeTestBot({ id: 'u-1', name: 'Free One', hostId: 'local', createdAt: 2000 }),
        home: makeFolderWorkspace({ id: 'home-u-1' })
      },
      {
        kind: 'bot' as const,
        id: 'local/u-2',
        bot: makeTestBot({ id: 'u-2', name: 'Free Two', hostId: 'local', createdAt: 3000 }),
        home: makeFolderWorkspace({ id: 'home-u-2' })
      }
    ]
    const initialLayout: FolderLayout = {
      folders: [{ id: 'folder-1', name: 'Team', icon: 'Layers', folded: false, keys: [] }],
      loose: []
    }
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initialLayout))
    useAppStore.setState({ pinnedBotIds: ['local/pin-1', 'local/pin-2'] })

    const clearSelection = vi.fn()
    const folderDrag: FolderDrag = {
      layout: initialLayout,
      savedEntries: entries,
      selectedEntries: [entries[0]!, entries[2]!, entries[3]!],
      clearSelection
    }
    let latestDraggedKeys: readonly string[] = []

    function BatchHarness() {
      const listRef = useRef<HTMLDivElement>(null)
      const drag = useBotSidebarReorder(entries, listRef, true, folderDrag, true)
      latestDraggedKeys = drag.draggedKeys
      return (
        <div ref={listRef} data-bot-sidebar-list="">
          <div data-bot-folder="folder-1">Team</div>
          {entries.map((entry, fallbackIndex) => {
            const slot = drag.dragSlotById.get(entry.id)
            return (
              <BotSidebarDragFrame
                key={entry.id}
                id={entry.id}
                drag={{
                  index: slot?.index ?? fallbackIndex,
                  bucketKey: slot?.bucketKey,
                  dragging: drag.state.draggingGroupId === entry.id,
                  settling: drag.state.draggingGroupId !== null,
                  offset: 0,
                  onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                }}
              >
                <div data-project-group-header-drag-handle="">{entry.id}</div>
              </BotSidebarDragFrame>
            )
          })}
        </div>
      )
    }

    const { container } = render(<BatchHarness />)
    const folderEl = container.querySelector<HTMLElement>('[data-bot-folder="folder-1"]')!
    const u1Handle = container.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/u-1"] [data-project-group-header-drag-handle]'
    )!
    const pin1Handle = container.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/pin-1"] [data-project-group-header-drag-handle]'
    )!
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(folderEl)

    // Starting a drag on a pinned bot with mixed selection only drags that single pinned bot.
    fireEvent.pointerDown(pin1Handle, { button: 0, pointerId: 1, clientX: 20, clientY: 10 })
    expect(latestDraggedKeys).toEqual(['local/pin-1'])
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 20, clientY: 50 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 50 })
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([])
    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-1', 'local/pin-2'])

    // Starting a drag on an unpinned bot while a pinned bot is also selected filters out pinned bots.
    fireEvent.pointerDown(u1Handle, { button: 0, pointerId: 2, clientX: 20, clientY: 80 })
    expect(latestDraggedKeys).toEqual(['local/u-1', 'local/u-2'])
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientX: 20, clientY: 20 })
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 20, clientY: 20 })

    await waitFor(() => {
      expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([
        'local/u-1',
        'local/u-2'
      ])
    })
    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-1', 'local/pin-2'])
    expect(clearSelection).toHaveBeenCalledTimes(1)

    // Direct dropInBotFolders call also strips pinned keys defensively.
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initialLayout))
    const listEl = container.querySelector<HTMLElement>('[data-bot-sidebar-list]')!
    dropInBotFolders(
      new PointerEvent('pointerup', { clientX: 20, clientY: 20 }),
      'local/u-1',
      listEl,
      folderDrag,
      ['local/pin-1', 'local/u-1'],
      true,
      { all: ['local/pin-1', 'local/pin-2'], visible: ['local/pin-1', 'local/pin-2'] }
    )
    await waitFor(() => {
      expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([
        'local/u-1'
      ])
    })
  })

  it('reorders pinned bots in non-manual sort mode with folders enabled and blocks dropping pinned bots over folders or No folder', async () => {
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/pin-1',
        bot: makeTestBot({ id: 'pin-1', name: 'Pin One', hostId: 'local', createdAt: 1000 }),
        home: makeFolderWorkspace({ id: 'home-pin-1' })
      },
      {
        kind: 'bot' as const,
        id: 'local/pin-2',
        bot: makeTestBot({ id: 'pin-2', name: 'Pin Two', hostId: 'local', createdAt: 2000 }),
        home: makeFolderWorkspace({ id: 'home-pin-2' })
      },
      {
        kind: 'bot' as const,
        id: 'local/u-1',
        bot: makeTestBot({ id: 'u-1', name: 'Folder Member', hostId: 'local', createdAt: 3000 }),
        home: makeFolderWorkspace({ id: 'home-u-1' })
      }
    ]
    const initialLayout: FolderLayout = {
      folders: [
        { id: 'folder-1', name: 'Work', icon: 'Layers', folded: false, keys: ['local/u-1'] }
      ],
      loose: []
    }
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initialLayout))
    useAppStore.setState({
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
      pinnedBotIds: ['local/pin-1', 'local/pin-2']
    })

    const folderDrag: FolderDrag = {
      layout: initialLayout,
      savedEntries: entries,
      selectedEntries: [],
      clearSelection: vi.fn()
    }

    function NonManualFolderHarness() {
      const listRef = useRef<HTMLDivElement>(null)
      const drag = useBotSidebarReorder(entries, listRef, false, folderDrag, true)
      return (
        <div>
          <div data-sidebar-section-header="bots">Bots</div>
          <div ref={listRef} data-bot-sidebar-list="">
            <div data-bot-folder="folder-1">Work</div>
            {entries.map((entry, fallbackIndex) => {
              const slot = drag.dragSlotById.get(entry.id)
              const frame = (
                <BotSidebarDragFrame
                  key={entry.id}
                  id={entry.id}
                  drag={{
                    index: slot?.index ?? fallbackIndex,
                    bucketKey: slot?.bucketKey,
                    dragging: drag.state.draggingGroupId === entry.id,
                    settling: drag.state.draggingGroupId !== null,
                    offset: 0,
                    onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                  }}
                >
                  <div data-project-group-header-drag-handle="">{entry.id}</div>
                </BotSidebarDragFrame>
              )
              return entry.id === 'local/u-1' ? (
                <div key={entry.id} data-bot-parent-folder="folder-1">
                  {frame}
                </div>
              ) : (
                frame
              )
            })}
            <div data-bot-no-folder="">No folder</div>
          </div>
        </div>
      )
    }

    const { container } = render(<NonManualFolderHarness />)
    const pin1El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/pin-1"]')!
    const pin2El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/pin-2"]')!
    const u1El = container.querySelector<HTMLElement>('[data-bot-sidebar-entry="local/u-1"]')!
    const folderEl = container.querySelector<HTMLElement>('[data-bot-folder="folder-1"]')!
    const noFolderEl = container.querySelector<HTMLElement>('[data-bot-no-folder]')!
    const headerEl = container.querySelector<HTMLElement>('[data-sidebar-section-header="bots"]')!
    const pin1Handle = pin1El.querySelector<HTMLElement>('[data-project-group-header-drag-handle]')!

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
    vi.spyOn(pin1El, 'getBoundingClientRect').mockReturnValue(mockRect(0, 40))
    vi.spyOn(pin2El, 'getBoundingClientRect').mockReturnValue(mockRect(40, 40))
    vi.spyOn(u1El, 'getBoundingClientRect').mockReturnValue(mockRect(120, 40))

    let hoveredTarget: Element | null = folderEl
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => hoveredTarget)
    const rafQueue = new Map<number, FrameRequestCallback>()
    let nextRafId = 1
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = nextRafId++
      rafQueue.set(id, callback)
      return id
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue.delete(id)
    })
    const flushAnimationFrames = () => {
      const callbacks = [...rafQueue.values()]
      rafQueue.clear()
      for (const callback of callbacks) {
        callback(0)
      }
    }

    // Dragging a pinned bot over folder, folder member, header, or No folder sets no drop highlight and does not move it into the folder.
    fireEvent.pointerDown(pin1Handle, { button: 0, pointerId: 1, clientX: 20, clientY: 10 })
    // First move promotes the drag so useBotFolderDrag attaches its pointermove listener.
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 20, clientY: 30 })
    for (const forbidden of [folderEl, u1El, noFolderEl, headerEl]) {
      hoveredTarget = forbidden
      fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 20, clientY: 130 })
      flushAnimationFrames()
      expect(forbidden.dataset.botFolderDrop).toBeUndefined()
    }
    hoveredTarget = folderEl
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 90 })
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([
      'local/u-1'
    ])
    expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-1', 'local/pin-2'])

    // Dragging a pinned bot onto another pinned bot in non-manual sort mode with folders enabled still highlights and reorders pinnedBotIds.
    hoveredTarget = pin2El
    fireEvent.pointerDown(pin1Handle, { button: 0, pointerId: 2, clientX: 20, clientY: 10 })
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientX: 20, clientY: 30 })
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientX: 20, clientY: 75 })
    flushAnimationFrames()
    expect(pin2El.dataset.botFolderDrop).toBe('after')
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 20, clientY: 75 })

    await waitFor(() => {
      expect(useAppStore.getState().pinnedBotIds).toEqual(['local/pin-2', 'local/pin-1'])
    })
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([
      'local/u-1'
    ])
  })

  it('keeps the sticky No folder drop zone hidden while dragging a pinned bot in SidebarBotsSectionContent', () => {
    const pinBot1 = makeTestBot({
      id: 'pin-1',
      name: 'Pin One',
      hostId: 'local',
      folderWorkspaceId: 'home-pin-1',
      createdAt: 1000
    })
    const pinBot2 = makeTestBot({
      id: 'pin-2',
      name: 'Pin Two',
      hostId: 'local',
      folderWorkspaceId: 'home-pin-2',
      createdAt: 2000
    })
    const folderBot = makeTestBot({
      id: 'u-1',
      name: 'Folder Bot',
      hostId: 'local',
      folderWorkspaceId: 'home-u-1',
      createdAt: 3000
    })
    const homePin1 = makeFolderWorkspace({ id: 'home-pin-1' })
    const homePin2 = makeFolderWorkspace({ id: 'home-pin-2' })
    const homeU1 = makeFolderWorkspace({ id: 'home-u-1' })
    publishBots([pinBot1, pinBot2, folderBot], { threadReplies: true, webhooks: undefined })
    useAppStore.setState({
      settings: getDefaultSettings('/fixture'),
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual' },
      pinnedBotIds: ['local/pin-1', 'local/pin-2'],
      folderWorkspaces: [homePin1, homePin2, homeU1]
    })
    // Include local/pin-1 in folder keys too so grouped.byKey.has('local/pin-1') would be true without the pin guard.
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          {
            id: 'folder-1',
            name: 'Work',
            icon: 'Layers',
            folded: false,
            keys: ['local/pin-1', 'local/u-1']
          }
        ],
        loose: []
      })
    )

    type EntryProp = NonNullable<ComponentProps<typeof SidebarBotsSectionContent>['Entry']>
    const StubBotEntry: EntryProp = ({ bot, drag, rowRef }) => (
      <BotSidebarDragFrame id={botSidebarEntryKey(bot)} drag={drag} rowRef={rowRef}>
        <div data-project-group-header-drag-handle="">{bot.name}</div>
      </BotSidebarDragFrame>
    )

    const { container } = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <SidebarBotsSectionContent Entry={StubBotEntry} onOpenBot={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    const pin1Handle = container.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/pin-1"] [data-project-group-header-drag-handle]'
    )!
    const folderBotHandle = container.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/u-1"] [data-project-group-header-drag-handle]'
    )!

    // Dragging a pinned bot must never reveal the sticky No folder drop zone.
    fireEvent.pointerDown(pin1Handle, { button: 0, pointerId: 1, clientX: 20, clientY: 10 })
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 20, clientY: 45 })
    expect(container.querySelector('[data-bot-no-folder]')).toBeNull()
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 45 })

    // Dragging an unpinned folder member DOES reveal the sticky No folder drop zone.
    fireEvent.pointerDown(folderBotHandle, { button: 0, pointerId: 2, clientX: 20, clientY: 90 })
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientX: 20, clientY: 130 })
    expect(container.querySelector('[data-bot-no-folder]')).not.toBeNull()
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 20, clientY: 130 })
    expect(container.querySelector('[data-bot-no-folder]')).toBeNull()
  })
})
