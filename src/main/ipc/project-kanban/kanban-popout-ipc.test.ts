import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type * as KanbanPopoutWindowModule from '../../window/kanban-popout-window'

const electronMock = vi.hoisted((): { focused: unknown } => ({ focused: null }))
const createOrFocusMock = vi.hoisted(() => vi.fn())
const closePopoutSpy = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => electronMock.focused },
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn()
  }
}))

vi.mock('../../window/kanban-popout-window', async (importOriginal) => {
  const actual = await importOriginal<typeof KanbanPopoutWindowModule>()
  return {
    ...actual,
    createOrFocusProjectKanbanPopout: (...args: unknown[]) => createOrFocusMock(...args),
    closeProjectKanbanPopout: () => {
      closePopoutSpy()
      actual.closeProjectKanbanPopout()
    }
  }
})

import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  appWindowOfKind,
  registerAppWindow,
  resetAppWindowRegistryForTests
} from '../../window/app-window-registry'
import { closeProjectKanbanPopout } from '../../window/kanban-popout-window'
import { assertTrustedClipboardTextSender } from '../../window/clipboard/clipboard-ipc-sender-trust'
import {
  registerProjectKanbanPopoutHandlers,
  unregisterProjectKanbanPopoutHandlers
} from './kanban-popout-ipc'

let nextWebContentsId = 100

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  type: ReturnType<WebContents['getType']> = 'window'
  send = vi.fn()
  isDestroyed = (): boolean => this.destroyed
  getType = (): ReturnType<WebContents['getType']> => this.type
  getURL = (): string => 'file:///orca/index.html'
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  closedCount = 0
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => false
  isMinimized = (): boolean => false
  isVisible = (): boolean => true
  restore = vi.fn()
  show = vi.fn()
  focus = vi.fn()
  close = vi.fn(() => {
    this.closedCount += 1
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  })
}

function createFakeWindow(): FakeWindow {
  return new FakeWindow()
}

function asBrowserWindow(win: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements all BrowserWindow methods read by app-window-registry and popout close logic.
  return win as unknown as BrowserWindow
}

function asIpcEvent(sender: FakeWebContents): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: popout IPC and clipboard trust checks inspect only event.sender.
  return { sender } as unknown as IpcMainInvokeEvent
}

function createFakeStore(initialSettings: Partial<GlobalSettings> = {}): {
  store: Store
  setSettings: (updates: Partial<GlobalSettings>) => void
} {
  let settings: Partial<GlobalSettings> = { ...initialSettings }
  const listeners = new Set<
    (updates: Partial<GlobalSettings>, nextSettings: GlobalSettings) => void
  >()
  const rawStore = {
    getUI: () => ({}),
    getSettings: () => settings,
    onSettingsChanged: (
      listener: (updates: Partial<GlobalSettings>, nextSettings: GlobalSettings) => void
    ) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: popout IPC and native settings projection read only getUI, getSettings, and onSettingsChanged from Store.
  const store = rawStore as unknown as Store

  return {
    store,
    setSettings: (updates) => {
      settings = { ...settings, ...updates }
      for (const listener of listeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test settings fixture passes partial updates to settings listeners.
        listener(updates, settings as GlobalSettings)
      }
    }
  }
}

beforeEach(() => {
  resetAppWindowRegistryForTests()
  createOrFocusMock.mockReset()
  closePopoutSpy.mockReset()
})

afterEach(() => {
  unregisterProjectKanbanPopoutHandlers()
  resetAppWindowRegistryForTests()
})

describe('Kanban popout lifecycle, IPC destroyed-window guards, and clipboard trust', () => {
  it('closes live kanban popout window and safely no-ops when destroyed or absent', () => {
    expect(() => closeProjectKanbanPopout()).not.toThrow()

    const popout = createFakeWindow()
    registerAppWindow(asBrowserWindow(popout), { kind: 'kanban', restore: 'none' })
    expect(appWindowOfKind('kanban')).toBe(popout)

    closeProjectKanbanPopout()
    expect(popout.close).toHaveBeenCalledTimes(1)
    expect(appWindowOfKind('kanban')).toBeNull()

    // Calling again after close/destroy is a safe no-op.
    expect(() => closeProjectKanbanPopout()).not.toThrow()
  })

  it('guards projectKanban:revealBotChat against destroyed mainWindow or webContents when enabled', () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (
        channel: string,
        listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
      ) => {
        handlers.set(channel, listener)
      }
    }
    const { store } = createFakeStore({ experimentalProjectKanban: true })

    registerProjectKanbanPopoutHandlers(store, undefined, ipc)
    const revealHandler = handlers.get('projectKanban:revealBotChat')
    expect(revealHandler).toBeDefined()

    const main = createFakeWindow()
    const popout = createFakeWindow()
    registerAppWindow(asBrowserWindow(main), { kind: 'main', restore: 'window-list' })
    registerAppWindow(asBrowserWindow(popout), { kind: 'kanban', restore: 'none' })

    const popoutEvent = asIpcEvent(popout.webContents)

    // Live main window receives the reveal IPC.
    revealHandler!(popoutEvent, { botId: 'bot-1', sessionId: 'sess-1' })
    expect(main.webContents.send).toHaveBeenCalledTimes(1)
    expect(main.webContents.send).toHaveBeenCalledWith('projectKanban:revealBotChat', {
      botId: 'bot-1',
      sessionId: 'sess-1'
    })

    // Destroyed webContents must never be called.
    main.webContents.send.mockClear()
    main.webContents.destroyed = true
    revealHandler!(popoutEvent, { botId: 'bot-1', sessionId: 'sess-1' })
    expect(main.webContents.send).not.toHaveBeenCalled()

    // Destroyed main window must never be called.
    main.webContents.destroyed = false
    main.destroyed = true
    revealHandler!(popoutEvent, { botId: 'bot-1', sessionId: 'sess-1' })
    expect(main.webContents.send).not.toHaveBeenCalled()
  })

  it('intercepts openPopout and revealBotChat as no-ops when disabled and closes open popout on true -> false', () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (
        channel: string,
        listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
      ) => {
        handlers.set(channel, listener)
      }
    }
    // Missing key defaults to disabled.
    const { store, setSettings } = createFakeStore({})

    registerProjectKanbanPopoutHandlers(store, undefined, ipc)
    const openHandler = handlers.get('projectKanban:openPopout')!
    const revealHandler = handlers.get('projectKanban:revealBotChat')!

    const main = createFakeWindow()
    registerAppWindow(asBrowserWindow(main), { kind: 'main', restore: 'window-list' })
    const mainEvent = asIpcEvent(main.webContents)

    // Disabled by default: openPopout and revealBotChat are safe no-ops.
    expect(() => openHandler(mainEvent)).not.toThrow()
    expect(createOrFocusMock).not.toHaveBeenCalled()
    expect(() => revealHandler(mainEvent, { botId: 'bot-1', sessionId: 'sess-1' })).not.toThrow()
    expect(main.webContents.send).not.toHaveBeenCalled()

    // Enabling immediately restores openPopout.
    setSettings({ experimentalProjectKanban: true })
    openHandler(mainEvent)
    expect(createOrFocusMock).toHaveBeenCalledTimes(1)

    // Register an open popout window and flip true -> false: must immediately close it.
    const popout = createFakeWindow()
    registerAppWindow(asBrowserWindow(popout), { kind: 'kanban', restore: 'none' })
    expect(appWindowOfKind('kanban')).toBe(popout)

    setSettings({ experimentalProjectKanban: false })
    expect(closePopoutSpy).toHaveBeenCalledTimes(1)
    expect(popout.close).toHaveBeenCalledTimes(1)
    expect(appWindowOfKind('kanban')).toBeNull()

    // Flipping true -> false again with no popout open is a safe no-op.
    closePopoutSpy.mockClear()
    expect(() => setSettings({ experimentalProjectKanban: false })).not.toThrow()
    expect(closePopoutSpy).toHaveBeenCalledTimes(1)

    // Once disabled again, openPopout and revealBotChat are blocked again.
    createOrFocusMock.mockClear()
    openHandler(mainEvent)
    expect(createOrFocusMock).not.toHaveBeenCalled()
    revealHandler(mainEvent, { botId: 'bot-1', sessionId: 'sess-1' })
    expect(main.webContents.send).not.toHaveBeenCalled()

    // Unregistering stops the single authoritative listener cleanly.
    unregisterProjectKanbanPopoutHandlers()
    closePopoutSpy.mockClear()
    setSettings({ experimentalProjectKanban: true })
    setSettings({ experimentalProjectKanban: false })
    expect(closePopoutSpy).not.toHaveBeenCalled()
  })

  it('grants text-only clipboard trust to kanban popout senders while rejecting untrusted senders', () => {
    const popout = createFakeWindow()
    registerAppWindow(asBrowserWindow(popout), { kind: 'kanban', restore: 'none' })

    expect(() => assertTrustedClipboardTextSender(asIpcEvent(popout.webContents))).not.toThrow()

    const unknownSender = new FakeWebContents()
    expect(() => assertTrustedClipboardTextSender(asIpcEvent(unknownSender))).toThrow(
      /Unauthorized clipboard IPC sender/i
    )
  })
})
