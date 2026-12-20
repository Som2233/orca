import { translateMain } from '../i18n/main-i18n'
import type { BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { openAppWindow } from './app-window-factory'
import { appWindowsOfKind } from './app-window-registry'

const kanbanPopoutTitle = (): string =>
  translateMain('native.dialog.projectKanbanTitle', 'Orca Project Board')

/** Opens or focuses the standalone secondary Project Kanban board window. */
export function createOrFocusProjectKanbanPopout(
  nativeSettings: NativeSettingsProjection | null,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): BrowserWindow {
  return openAppWindow({
    kind: 'kanban',
    html: 'kanban.html',
    partition: 'orca-project-kanban-popout',
    restore: 'none',
    title: kanbanPopoutTitle,
    size: { width: 1280, height: 820, minWidth: 760, minHeight: 520 },
    nativeSettings,
    getKeybindings: options.getKeybindings,
    routeMacAppPaste: true
  })
}

export function closeProjectKanbanPopout(): void {
  for (const entry of appWindowsOfKind('kanban')) {
    if (!entry.window.isDestroyed()) {
      entry.window.close()
    }
  }
}
