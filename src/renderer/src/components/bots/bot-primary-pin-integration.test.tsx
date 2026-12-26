// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import * as windowOwnership from '@/lib/workspace/ownership/window-ownership-identity'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '#shared/bots/bot.test-fixture'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import enCatalog from '@/i18n/locales/en.json'
import zhCatalog from '@/i18n/locales/zh.json'
import zhHantCatalog from '@/i18n/locales/zh-Hant.json'
import { hydrateBotPins, moveBotPin, readBotPins, saveBotPins, toggleBotPin } from './bot-pins'
import * as botFolderStorage from './bot-folder-storage'
import { BotFolderProvider } from './BotFolderProvider'
import { BotPinnedHeader } from './BotFolderRow'
import { FolderMenuContext, MoveToBotFolder } from './BotFolderMenu'
import { BotRow } from './BotRow'
import { SidebarBotsSectionContent } from './SidebarBotsSectionContent'
import { dropInBotFolders, resolveBotFolderDropTarget } from './use-bot-folder-drag'
import { useBotSidebarList } from './use-bot-sidebar-list'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const uiSetMock = vi.fn().mockResolvedValue(undefined)
const PINS_STORAGE_KEY = 'orca.botSidebarPins.v1'
const TEST_FOLDER_MENU_VALUE = {
  layout: { folders: [], loose: [] },
  rootIds: [],
  edit: vi.fn(),
  move: vi.fn(),
  pins: {
    listed: ['local/beta'],
    own: new Set(['local/beta']),
    filedIn: () => undefined,
    toggle: vi.fn(),
    shift: vi.fn()
  }
}

function makeEntry(id: string, name: string, createdAt: number, overrides?: { paused?: boolean }) {
  const bot = makeTestBot({
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folderWorkspaceId: `home-${id}`,
    createdAt,
    paused: overrides?.paused ?? false
  })
  return {
    kind: 'bot' as const,
    id: `local/${id}`,
    bot,
    home: makeFolderWorkspace({ id: `home-${id}`, folderPath: `/bots/${id}` })
  }
}

function resetPins(keys: readonly string[], folded = false): void {
  if (keys.length === 0 && !folded) {
    localStorage.removeItem(PINS_STORAGE_KEY)
  } else {
    localStorage.setItem(PINS_STORAGE_KEY, JSON.stringify({ keys, folded }))
  }
  saveBotPins(() => ({ keys, folded }))
}

beforeEach(() => {
  uiSetMock.mockClear()
  localStorage.clear()
  vi.spyOn(windowOwnership, 'isMainWindow').mockReturnValue(true)
  Reflect.set(window, 'api', {
    ui: { set: uiSetMock },
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing: false }),
      onChanged: () => () => {}
    },
    runtime: {
      call: vi.fn().mockResolvedValue({ ok: true, result: { bots: [], groups: [] } })
    }
  })
  hydrateBotPins()
  resetPins([])
  useAppStore.setState({
    primaryBotId: null,
    folderWorkspaces: [],
    collapsedGroups: new Set(),
    activeView: 'terminal',
    activeModal: 'none',
    activeWorktreeId: null,
    activeWorkspaceKey: null,
    botsVisibleHostIds: null,
    botSidebarView: {
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      sortBy: 'manual',
      hideSleepingBots: false,
      hidePausedBots: false
    }
  })
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
})

afterEach(() => {
  cleanup()
  resetPins([])
  vi.restoreAllMocks()
  publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
  useAppStore.setState({ folderWorkspaces: [], primaryBotId: null })
  localStorage.clear()
  Reflect.deleteProperty(window, 'api')
})

describe('Layer 1 Primary Bot coexistence with official #81647/#81950 sidebar pinning', () => {
  it('renders Primary Bot at Layer 1 ABOVE the official Pinned header and pinned rows', () => {
    const entries = [
      makeEntry('alpha', 'Alpha', 1000),
      makeEntry('beta', 'Beta', 2000),
      makeEntry('gamma', 'Gamma', 3000),
      makeEntry('delta', 'Delta', 4000)
    ]
    publishBots(
      entries.map((entry) => entry.bot),
      { threadReplies: false, webhooks: undefined },
      LOCAL_EXECUTION_HOST_ID
    )
    useAppStore.setState({
      folderWorkspaces: entries.map((entry) => entry.home),
      primaryBotId: 'gamma'
    })
    resetPins(['local/alpha', 'local/beta'])

    const EagerEntry = ({ bot, home, isActive, onOpen }: React.ComponentProps<typeof BotRow>) => (
      <div data-bot-sidebar-entry={`local/${bot.id}`}>
        <BotRow bot={bot} home={home} isActive={isActive} onOpen={onOpen} />
      </div>
    )

    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <SidebarBotsSectionContent
            onOpenBot={() => {}}
            standalone
            Entry={({ bot, home, isActive, onOpen }) => (
              <EagerEntry bot={bot} home={home} isActive={isActive} onOpen={onOpen} />
            )}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )

    const primarySection = document.querySelector<HTMLElement>('[data-bot-primary-section]')
    const pinsHeader = document.querySelector<HTMLElement>('[data-bot-pins-header]')
    const alphaRow = document.querySelector<HTMLElement>('[data-bot-row="local/alpha"]')
    const betaRow = document.querySelector<HTMLElement>('[data-bot-row="local/beta"]')

    expect(primarySection).not.toBeNull()
    expect(pinsHeader).not.toBeNull()
    expect(alphaRow).not.toBeNull()
    expect(betaRow).not.toBeNull()

    // Layer 1 Primary Bot sits strictly BEFORE the official Pinned header in document order.
    expect(
      Boolean(
        primarySection!.compareDocumentPosition(pinsHeader!) & Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBe(true)
    // Official Pinned header sits strictly BEFORE official pinned rows.
    expect(
      Boolean(pinsHeader!.compareDocumentPosition(alphaRow!) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)

    // Primary Bot keeps its elevated styling and larger avatar at Layer 1.
    const primaryCard = primarySection!.querySelector('[data-worktree-card-surface="true"]')
    expect(primaryCard?.getAttribute('data-primary-bot')).toBe('true')
    expect(primarySection!.querySelector('[data-bot-primary-badge]')).not.toBeNull()
    expect(primarySection!.querySelector('.size-11')).not.toBeNull()
  })

  it('deduplicates when Primary Bot is also in bot-pins without corrupting persisted pin order or breaking fold/unfold/pin/unpin/reorder', () => {
    const entries: BotSidebarSelectionEntry[] = [
      makeEntry('alpha', 'Alpha', 1000),
      makeEntry('beta', 'Beta', 2000),
      makeEntry('gamma', 'Gamma', 3000),
      makeEntry('delta', 'Delta', 4000)
    ]

    resetPins(['local/alpha', 'local/beta', 'local/gamma'])
    useAppStore.setState({ primaryBotId: 'beta' })

    const { result, rerender } = renderHook(() =>
      useBotSidebarList(entries, null, null, false, true)
    )

    // Beta renders once at Layer 1; official Pinned lists alpha and gamma without duplicating beta.
    expect(result.current.primary?.id).toBe('local/beta')
    expect(result.current.pinned?.listed).toEqual(['local/alpha', 'local/gamma'])
    expect(result.current.nonPrimaryRows.map((row) => row.id)).toEqual([
      'local/alpha',
      'local/gamma',
      'local/delta'
    ])
    expect(result.current.rows.filter((row) => row.id === 'local/beta')).toHaveLength(1)
    expect(result.current.topCount).toBe(2)

    // Persisted bot-pins in localStorage retains beta intact.
    expect(readBotPins().keys).toEqual(['local/alpha', 'local/beta', 'local/gamma'])

    // Folding Pinned hides alpha & gamma (count = 2) while Primary Bot stays visible at Layer 1.
    const listRef = { current: null }
    const headerView = render(
      <BotFolderProvider
        enabled
        list={result.current}
        order={entries.map((entry) => entry.id)}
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
        <BotPinnedHeader list={result.current} onReview={() => {}} />
      </BotFolderProvider>
    )

    const foldButton = headerView.container.querySelector<HTMLButtonElement>(
      '[data-bot-pins-header] button'
    )
    expect(foldButton).not.toBeNull()
    fireEvent.click(foldButton!)
    rerender()

    expect(readBotPins().folded).toBe(true)
    expect(result.current.primary?.id).toBe('local/beta')
    expect(result.current.pinned?.folded).toBe(true)
    expect(result.current.nonPrimaryRows.map((row) => row.id)).toEqual(['local/delta'])

    // Unfold Pinned again.
    act(() => {
      saveBotPins(() => ({ folded: false }))
    })
    rerender()
    expect(result.current.pinned?.folded).toBe(false)
    headerView.unmount()

    // Official pin reorder (`moveBotPin`) moves gamma ahead of alpha without dropping beta's persisted slot.
    act(() => {
      expect(moveBotPin(result.current.pinned!.listed, 'local/gamma', 0)).toBe(true)
    })
    rerender()
    expect(result.current.pinned?.listed).toEqual(['local/gamma', 'local/alpha'])
    expect(readBotPins().keys).toEqual(['local/gamma', 'local/beta', 'local/alpha'])

    // Official unpin (`toggleBotPin`) removes alpha while preserving beta and gamma.
    act(() => {
      toggleBotPin('local/alpha', 'Alpha', false)
    })
    rerender()
    expect(result.current.pinned?.listed).toEqual(['local/gamma'])
    expect(readBotPins().keys).toEqual(['local/gamma', 'local/beta'])

    // When Primary Bot is the ONLY remaining pin, Pinned section cleanly disappears (no empty header).
    act(() => {
      toggleBotPin('local/gamma', 'Gamma', false)
    })
    rerender()
    expect(readBotPins().keys).toEqual(['local/beta'])
    expect(result.current.pinned).toBeNull()
    expect(result.current.primary?.id).toBe('local/beta')

    // Unsetting Primary restores beta cleanly into official Pinned.
    act(() => {
      useAppStore.setState({ primaryBotId: null })
    })
    rerender()
    expect(result.current.primary).toBeNull()
    expect(result.current.pinned?.listed).toEqual(['local/beta'])
  })

  it('keeps Primary Bot visible under Hide paused and Hide sleeping and enforces drag/menu boundaries', () => {
    const entries: BotSidebarSelectionEntry[] = [
      makeEntry('alpha', 'Alpha', 1000, { paused: true }),
      makeEntry('beta', 'Beta', 2000, { paused: true })
    ]
    useAppStore.setState({
      primaryBotId: 'alpha',
      botSidebarView: {
        ...DEFAULT_BOT_SIDEBAR_VIEW,
        sortBy: 'manual',
        hidePausedBots: true,
        hideSleepingBots: true
      }
    })

    const { result } = renderHook(() => useBotSidebarList(entries, null, null, false, true))
    expect(result.current.primary?.id).toBe('local/alpha')
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['local/alpha'])

    // Primary Bot hides Pin/Unpin and Move to folder in MoveToBotFolder while non-primary keeps them.
    const primaryMenu = render(
      <FolderMenuContext.Provider value={TEST_FOLDER_MENU_VALUE}>
        <ContextMenu>
          <ContextMenuTrigger>Primary</ContextMenuTrigger>
          <ContextMenuContent>
            <MoveToBotFolder keys={['local/alpha']} />
          </ContextMenuContent>
        </ContextMenu>
      </FolderMenuContext.Provider>
    )
    fireEvent.contextMenu(screen.getByText('Primary'))
    expect(screen.queryByRole('menuitem', { name: /Pin|Unpin/ })).toBeNull()
    expect(screen.queryByText('Move to folder')).toBeNull()
    primaryMenu.unmount()

    // Drag-and-drop rejects dropping onto [data-bot-primary-section] or dragging Primary Bot.
    const list = document.createElement('div')
    const primarySection = document.createElement('div')
    primarySection.dataset.botPrimarySection = ''
    const primaryEntry = document.createElement('div')
    primaryEntry.dataset.botSidebarEntry = 'local/alpha'
    primarySection.append(primaryEntry)
    list.append(primarySection)
    document.body.append(list)

    const pointer = new MouseEvent('pointerup', { clientX: 10, clientY: 10 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom PointerEvent extends MouseEvent and only clientX/clientY are read.
    const pointerEvent = pointer as PointerEvent
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(primaryEntry)
    const saveFoldersSpy = vi.spyOn(botFolderStorage, 'saveFolders').mockResolvedValue(true)

    expect(
      resolveBotFolderDropTarget(list, pointerEvent, 'local/beta', true, 'local/alpha')
    ).toBeNull()
    expect(
      resolveBotFolderDropTarget(list, pointerEvent, 'local/alpha', true, 'local/alpha')
    ).toBeNull()
    dropInBotFolders(
      pointerEvent,
      'local/alpha',
      list,
      {
        layout: { folders: [], loose: [] },
        order: ['local/alpha', 'local/beta'],
        visibleEntries: entries,
        selectedEntries: [],
        clearSelection: vi.fn()
      },
      ['local/alpha'],
      true,
      true,
      ['local/beta'],
      'local/alpha'
    )
    expect(saveFoldersSpy).not.toHaveBeenCalled()
    list.remove()
  })
})

describe('Official sidebar pinning & Primary Bot Chinese localization completeness', () => {
  it('translates every bots.pins.* key in zh.json and zh-Hant.json with non-empty Chinese text and omits stale bots.pins.added', () => {
    const enPins: Record<string, string> = enCatalog.bots.pins
    const zhPins: Record<string, string> = zhCatalog.bots.pins
    const zhHantPins: Record<string, string> = zhHantCatalog.bots.pins
    const cjkPattern = /[\u4e00-\u9fff]/

    const enKeys = Object.keys(enPins).sort()
    expect(enKeys).toEqual(['also', 'last', 'position', 'removed', 'saveFailed'])
    expect(Object.hasOwn(enPins, 'added')).toBe(false)
    expect(Object.hasOwn(zhPins, 'added')).toBe(false)
    expect(Object.hasOwn(zhHantPins, 'added')).toBe(false)

    for (const key of enKeys) {
      expect(typeof zhPins[key]).toBe('string')
      expect(zhPins[key]!.trim().length).toBeGreaterThan(0)
      expect(zhPins[key]).not.toBe(enPins[key])
      expect(zhPins[key]).toMatch(cjkPattern)

      expect(typeof zhHantPins[key]).toBe('string')
      expect(zhHantPins[key]!.trim().length).toBeGreaterThan(0)
      expect(zhHantPins[key]).not.toBe(enPins[key])
      expect(zhHantPins[key]).toMatch(cjkPattern)
    }

    // Folder hiddenByHost & size_one plus Primary Bot UI strings are localized in both Chinese catalogs.
    expect(zhCatalog.bots.folders.hiddenByHost).toMatch(cjkPattern)
    expect(zhHantCatalog.bots.folders.hiddenByHost).toMatch(cjkPattern)
    expect(zhHantCatalog.bots.folders.size_one).toMatch(cjkPattern)

    expect(zhCatalog.bots.row.primaryBadge).toMatch(cjkPattern)
    expect(zhCatalog.bots.row.setPrimary).toMatch(cjkPattern)
    expect(zhCatalog.bots.row.unsetPrimary).toMatch(cjkPattern)
    expect(zhCatalog.bots.primary.notFound).toMatch(cjkPattern)
    expect(zhCatalog.bots.primary.hostOffline).toMatch(cjkPattern)
    expect(zhCatalog.keybindings.title.botPrimaryOpenHome).toMatch(cjkPattern)

    expect(zhHantCatalog.bots.row.primaryBadge).toMatch(cjkPattern)
    expect(zhHantCatalog.bots.row.setPrimary).toMatch(cjkPattern)
    expect(zhHantCatalog.bots.row.unsetPrimary).toMatch(cjkPattern)
    expect(zhHantCatalog.bots.primary.notFound).toMatch(cjkPattern)
    expect(zhHantCatalog.bots.primary.hostOffline).toMatch(cjkPattern)
    expect(zhHantCatalog.keybindings.title.botPrimaryOpenHome).toMatch(cjkPattern)
  })
})
