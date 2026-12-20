import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { KeybindingContext } from '../../../../shared/keybindings/types'
import type { ShortcutDispatchInput } from './app-command-handlers'

const BLOCKED_KANBAN_SHORTCUT_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], .xterm, .xterm-helper-textarea, [data-native-chat-prompt-editor]'

/** Rejects editable inputs and xterm terminal targets so Project Board shortcut never hijacks typing. */
export function isProjectKanbanShortcutBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.isContentEditable) {
    return true
  }
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true
  }
  return target.closest(BLOCKED_KANBAN_SHORTCUT_SELECTOR) !== null
}

export function shouldRunProjectKanbanShortcut(
  input:
    | (Pick<ShortcutDispatchInput, 'defaultPrevented' | 'isComposing' | 'target'> & {
        repeat?: boolean
      })
    | undefined,
  keybindingContext: KeybindingContext
): boolean {
  if (!isMainWindow()) {
    return false
  }
  if (!input) {
    return true
  }
  if (input.defaultPrevented || input.isComposing || input.repeat) {
    return false
  }
  if (keybindingContext === 'terminal') {
    return false
  }
  return !isProjectKanbanShortcutBlockedTarget(input.target)
}

export function createProjectKanbanShortcutHandler(
  input: ShortcutDispatchInput | undefined,
  keybindingContext: KeybindingContext,
  claim: () => boolean
): () => boolean {
  return () => {
    if (!shouldRunProjectKanbanShortcut(input, keybindingContext)) {
      return false
    }
    return claim()
  }
}
