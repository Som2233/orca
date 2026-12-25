import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import {
  closeProjectKanbanPopout,
  createOrFocusProjectKanbanPopout
} from '../../window/kanban-popout-window'
import { isProjectKanbanEnabled } from '../../../shared/settings/project-kanban-setting'
import { mainWindow, senderIs } from '../../window/app-window-registry'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { isFullTrustUIRenderer } from '../ui'

export const PROJECT_KANBAN_POPOUT_IPC_CHANNELS = [
  'projectKanban:openPopout',
  'projectKanban:revealBotChat'
] as const

let stopKanbanPopoutSettingsWatch: (() => void) | null = null
let registeredOnMainIpc = false

export function unregisterProjectKanbanPopoutHandlers(): void {
  stopKanbanPopoutSettingsWatch?.()
  stopKanbanPopoutSettingsWatch = null
  if (registeredOnMainIpc) {
    registeredOnMainIpc = false
    for (const channel of PROJECT_KANBAN_POPOUT_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
}

export function registerProjectKanbanPopoutHandlers(
  store: Store,
  keybindings?: KeybindingService,
  ipc: IpcHandleRegistrar = ipcMain
): () => void {
  const nativeSettings = createStoreNativeSettingsProjection(store)
  if (ipc === ipcMain) {
    for (const channel of PROJECT_KANBAN_POPOUT_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
    registeredOnMainIpc = true
  }

  stopKanbanPopoutSettingsWatch?.()
  const unsubscribe =
    store.onSettingsChanged?.((updates, settings) => {
      if ('experimentalProjectKanban' in updates && !isProjectKanbanEnabled(settings)) {
        closeProjectKanbanPopout()
      }
    }) ?? null
  stopKanbanPopoutSettingsWatch = unsubscribe

  ipc.handle('projectKanban:openPopout', (event): void => {
    if (!isFullTrustUIRenderer(event.sender) || !isProjectKanbanEnabled(store.getSettings())) {
      return
    }
    createOrFocusProjectKanbanPopout(nativeSettings, {
      getKeybindings: () => keybindings?.getOverrides()
    })
  })

  ipc.handle(
    'projectKanban:revealBotChat',
    (event, args: { botId?: unknown; sessionId?: unknown }): void => {
      if (
        (!senderIs(event.sender, 'kanban') && !isFullTrustUIRenderer(event.sender)) ||
        !isProjectKanbanEnabled(store.getSettings())
      ) {
        return
      }
      const botId = typeof args?.botId === 'string' && args.botId.trim() ? args.botId.trim() : null
      const sessionId =
        typeof args?.sessionId === 'string' && args.sessionId.trim() ? args.sessionId.trim() : null
      if (!botId) {
        return
      }
      const main = mainWindow()
      if (!main || main.isDestroyed() || main.webContents.isDestroyed()) {
        return
      }
      if (!isBackgroundLaunch()) {
        safelyRevealWindow(main)
      }
      if (main.isDestroyed() || main.webContents.isDestroyed()) {
        return
      }
      main.webContents.send('projectKanban:revealBotChat', { botId, sessionId })
    }
  )

  return () => {
    if (stopKanbanPopoutSettingsWatch === unsubscribe) {
      stopKanbanPopoutSettingsWatch?.()
      stopKanbanPopoutSettingsWatch = null
    }
    if (ipc === ipcMain && registeredOnMainIpc) {
      registeredOnMainIpc = false
      for (const channel of PROJECT_KANBAN_POPOUT_IPC_CHANNELS) {
        ipcMain.removeHandler(channel)
      }
    }
  }
}
