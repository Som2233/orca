import { isGlobalUserComposingActive } from './global-composing-focus-state'
import { isAppSilencedByMacosFocus } from './macos-focus-state'
import { getMacosNotificationBundleId } from './macos-notification-bundle-id'
import { isAppSilencedByWindowsFocusAssist } from './windows-focus-state'
import { getWindowsNotificationAppUserModelId } from './windows-notification-app-user-model-id'

export {
  getGlobalComposingState,
  isGlobalUserComposingActive,
  onGlobalComposingStateChanged,
  resetGlobalComposingState,
  TERMINAL_PTY_COMPOSING_WINDOW_MS,
  updateGlobalComposingState
} from './global-composing-focus-state'

/** True when a system Focus or active user composing should silence Orca's intrusive alerts. */
export async function isOrcaSilencedByFocus(): Promise<boolean> {
  if (isGlobalUserComposingActive()) {
    return true
  }
  if (process.platform === 'darwin') {
    return isAppSilencedByMacosFocus(getMacosNotificationBundleId())
  }
  if (process.platform === 'win32') {
    return isAppSilencedByWindowsFocusAssist(getWindowsNotificationAppUserModelId())
  }
  return false
}
