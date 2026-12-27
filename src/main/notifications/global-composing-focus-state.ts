// Headless-safe global user composing focus state store (zero Electron imports so orcad stays clean) (SRC-24/25).
import type { GlobalComposingState } from '../../shared/attention/outbox-gate-types'

/** Terminal PTY keystrokes keep focus protection active for < 4 seconds (SRC-25). */
export const TERMINAL_PTY_COMPOSING_WINDOW_MS = 4_000
/** Bounded failsafe TTL across chat/editor/browser surfaces so renderer crash/disconnect never wedges L2 outbox (M-03). */
export const GLOBAL_COMPOSING_STALE_TTL_MS = 25_000

const INITIAL_COMPOSING_STATE: GlobalComposingState = {
  active: false,
  surfaces: [],
  lastKeystrokeAt: null,
  updatedAt: 0
}

let globalComposingState: GlobalComposingState = INITIAL_COMPOSING_STATE
let composingExpiryTimer: ReturnType<typeof setTimeout> | null = null
const composingListeners = new Set<(state: GlobalComposingState) => void>()

function isTerminalOnlySurfaces(state: GlobalComposingState): boolean {
  return state.surfaces.length > 0 && state.surfaces.every((surface) => surface === 'terminal_pty')
}

function clearComposingExpiryTimer(): void {
  if (composingExpiryTimer) {
    clearTimeout(composingExpiryTimer)
    composingExpiryTimer = null
  }
}

function notifyComposingListeners(state: GlobalComposingState): void {
  for (const listener of composingListeners) {
    listener(state)
  }
}

export type UpdateGlobalComposingOptions = {
  /** Override failsafe TTL in milliseconds (primarily for fast deterministic tests). */
  ttlMs?: number
}

export function updateGlobalComposingState(
  state: GlobalComposingState,
  options?: UpdateGlobalComposingOptions
): GlobalComposingState {
  clearComposingExpiryTimer()
  globalComposingState = {
    active: state.active,
    surfaces: [...state.surfaces],
    lastKeystrokeAt: state.lastKeystrokeAt,
    updatedAt: state.updatedAt
  }
  notifyComposingListeners(globalComposingState)

  if (globalComposingState.active) {
    const ttlMs =
      options?.ttlMs ??
      (isTerminalOnlySurfaces(globalComposingState)
        ? TERMINAL_PTY_COMPOSING_WINDOW_MS
        : GLOBAL_COMPOSING_STALE_TTL_MS)
    if (ttlMs > 0) {
      composingExpiryTimer = setTimeout(() => {
        composingExpiryTimer = null
        if (!globalComposingState.active) {
          return
        }
        globalComposingState = {
          active: false,
          surfaces: [],
          lastKeystrokeAt: globalComposingState.lastKeystrokeAt,
          updatedAt: Date.now()
        }
        notifyComposingListeners(globalComposingState)
      }, ttlMs)
      composingExpiryTimer.unref?.()
    }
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

/** True while the user is actively typing/composing on any tracked surface (bounded by 4s PTY / 25s stale failsafe TTL). */
export function isGlobalUserComposingActive(now = Date.now()): boolean {
  const state = globalComposingState
  if (!state.active) {
    return false
  }
  // If only terminal_pty is active, honor the <4s recency window strictly.
  if (isTerminalOnlySurfaces(state)) {
    const refAt = state.lastKeystrokeAt ?? state.updatedAt
    if (refAt > 0 && now - refAt >= TERMINAL_PTY_COMPOSING_WINDOW_MS) {
      return false
    }
    return true
  }
  const lastActivityAt = Math.max(state.updatedAt, state.lastKeystrokeAt ?? 0)
  if (lastActivityAt > 0 && now - lastActivityAt >= GLOBAL_COMPOSING_STALE_TTL_MS) {
    return false
  }
  return true
}
