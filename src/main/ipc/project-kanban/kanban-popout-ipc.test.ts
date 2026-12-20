import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import type { Store } from '../../persistence/loading-store/store'

const electronMock = vi.hoisted((): { focused: unknown } => ({ focused: null }))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => electronMock.focused },
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn()
  }
}))

import {
  appWindowOfKind,
  registerAppWindow,
  resetAppWindowRegistryForTests
} from '../../window/app-window-registry'
import { closeProjectKanbanPopout } from '../../window/kanban-popout-window'
import { assertTrustedClipboardTextSender } from '../../window/clipboard/clipboard-ipc-sender-trust'
import { registerProjectKanbanPopoutHandlers } from './kanban-popout-ipc'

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

function createFakeStore(): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: native settings projection reads only getUI and getSettings from Store.
  return {
    getUI: () => ({}),
    getSettings: () => ({})
  } as unknown as Store
}

beforeEach(() => {
  resetAppWindowRegistryForTests()
})

afterEach(() => {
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

  it('guards projectKanban:revealBotChat against destroyed mainWindow or webContents', () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (
        channel: string,
        listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
      ) => {
        handlers.set(channel, listener)
      }
    }
    const store = createFakeStore()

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
