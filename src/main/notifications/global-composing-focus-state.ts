// Headless-safe global user composing focus state store (zero Electron imports so orcad stays clean) (SRC-24/25).
import type { GlobalComposingState } from '../../shared/attention/outbox-gate-types'

/** Terminal PTY keystrokes keep focus protection active for < 4 seconds (SRC-25). */
export const TERMINAL_PTY_COMPOSING_WINDOW_MS = 4_000

const INITIAL_COMPOSING_STATE: GlobalComposingState = {
  active: false,
  surfaces: [],
  lastKeystrokeAt: null,
  updatedAt: 0
}

let globalComposingState: GlobalComposingState = INITIAL_COMPOSING_STATE
const composingListeners = new Set<(state: GlobalComposingState) => void>()

export function updateGlobalComposingState(state: GlobalComposingState): GlobalComposingState {
  globalComposingState = {
    active: state.active,
    surfaces: [...state.surfaces],
    lastKeystrokeAt: state.lastKeystrokeAt,
    updatedAt: state.updatedAt
  }
  for (const listener of composingListeners) {
    listener(globalComposingState)
  }
  return globalComposingState
}

export function getGlobalComposingState(): GlobalComposingState {
  return globalComposingState
}

export function resetGlobalComposingState(): void {
  updateGlobalComposingState(INITIAL_COMPOSING_STATE)
}

export function onGlobalComposingStateChanged(
  listener: (state: GlobalComposingState) => void
): () => void {
  composingListeners.add(listener)
  return () => {
    composingListeners.delete(listener)
  }
}

/** True while the user is actively typing/composing on any tracked surface (chat, editor, terminal PTY <4s, browser form). */
export function isGlobalUserComposingActive(now = Date.now()): boolean {
  const state = globalComposingState
  if (!state.active) {
    return false
  }
  // If only terminal_pty is active, honor the <4s recency window strictly.
  if (
    state.surfaces.length > 0 &&
    state.surfaces.every((surface) => surface === 'terminal_pty') &&
    state.lastKeystrokeAt !== null &&
    now - state.lastKeystrokeAt >= TERMINAL_PTY_COMPOSING_WINDOW_MS
  ) {
    return false
  }
  return true
}
