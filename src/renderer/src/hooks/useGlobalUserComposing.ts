// Global user composing guard across all 4 surfaces (chat input, document/Monaco editor, terminal PTY <4s, browser forms) (SRC-25).
import { useEffect, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  GlobalComposingState,
  GlobalComposingSurface
} from '../../../shared/attention/outbox-gate-types'

const LOCAL_RUNTIME = { kind: 'local' } as const

export const TERMINAL_PTY_COMPOSING_WINDOW_MS = 4_000
export const COMPOSING_KEEPALIVE_INTERVAL_MS = 12_000

const INITIAL_STATE: GlobalComposingState = {
  active: false,
  surfaces: [],
  lastKeystrokeAt: null,
  updatedAt: 0
}

let currentGlobalComposingState: GlobalComposingState = INITIAL_STATE

export function readCurrentGlobalComposingState(): GlobalComposingState {
  return currentGlobalComposingState
}

export function setCurrentGlobalComposingStateForTests(state: GlobalComposingState): void {
  currentGlobalComposingState = {
    active: state.active,
    surfaces: [...state.surfaces],
    lastKeystrokeAt: state.lastKeystrokeAt,
    updatedAt: state.updatedAt
  }
}

export function isGlobalComposingActiveNow(now = Date.now()): boolean {
  const state = currentGlobalComposingState
  if (!state.active) {
    return false
  }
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

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit'
])

function readElementProperty(target: EventTarget, key: string): unknown {
  return Reflect.get(target, key)
}

/** Classifies a DOM focus/input target into one of the 4 protected composing surfaces. */
export function classifyComposingSurface(
  target: EventTarget | null
): GlobalComposingSurface | null {
  if (!target || typeof target !== 'object') {
    return null
  }
  const rawTag = readElementProperty(target, 'tagName')
  const tag = typeof rawTag === 'string' ? rawTag.toUpperCase() : ''
  const rawClosest = readElementProperty(target, 'closest')
  const closest = (selector: string): unknown =>
    typeof rawClosest === 'function' ? rawClosest.call(target, selector) : null

  if (closest('.monaco-editor, [data-monaco-editor], .cm-editor, [data-document-editor]')) {
    return 'document_editor'
  }
  if (closest('.xterm, .xterm-helper-textarea, [data-terminal-pty], [data-pane-kind="terminal"]')) {
    return 'terminal_pty'
  }
  if (
    tag === 'WEBVIEW' ||
    closest('webview, [data-browser-pane], [data-browser-form], [data-surface="browser"]')
  ) {
    return 'browser_form'
  }
  if (tag === 'TEXTAREA' || readElementProperty(target, 'isContentEditable') === true) {
    return 'chat_input'
  }
  if (tag === 'INPUT') {
    const rawType = readElementProperty(target, 'type')
    const inputType = typeof rawType === 'string' ? rawType.toLowerCase() : 'text'
    if (!NON_TEXT_INPUT_TYPES.has(inputType)) {
      return 'chat_input'
    }
  }
  return null
}

export type GlobalComposingTracker = {
  recordFocusIn: (target: EventTarget | null, now?: number) => GlobalComposingState
  recordFocusOut: (nextTarget: EventTarget | null, now?: number) => GlobalComposingState
  recordKeystroke: (target: EventTarget | null, now?: number) => GlobalComposingState
  recordCompositionStart: (target: EventTarget | null, now?: number) => GlobalComposingState
  recordCompositionEnd: (target: EventTarget | null, now?: number) => GlobalComposingState
  recordTerminalPtyInput: (now?: number) => GlobalComposingState
  recompute: (now?: number) => GlobalComposingState
  getState: () => GlobalComposingState
}

function sameComposingState(a: GlobalComposingState, b: GlobalComposingState): boolean {
  if (a.active !== b.active || a.surfaces.length !== b.surfaces.length) {
    return false
  }
  return a.surfaces.every((surface, index) => surface === b.surfaces[index])
}

/** Pure state machine tracking active user composing across all 4 surfaces with <4s terminal PTY decay. */
export function createGlobalComposingTracker(options?: {
  onStateChange?: (state: GlobalComposingState) => void
  terminalWindowMs?: number
}): GlobalComposingTracker {
  const terminalWindowMs = options?.terminalWindowMs ?? TERMINAL_PTY_COMPOSING_WINDOW_MS
  let focusedSurface: GlobalComposingSurface | null = null
  let imeComposing = false
  let lastKeystrokeAt: number | null = null
  let lastTerminalKeystrokeAt: number | null = null
  let state: GlobalComposingState = INITIAL_STATE

  const compute = (now: number): GlobalComposingState => {
    const surfaces: GlobalComposingSurface[] = []
    if (imeComposing && focusedSurface !== 'document_editor' && focusedSurface !== 'browser_form') {
      surfaces.push('chat_input')
    }
    if (focusedSurface === 'chat_input' && !surfaces.includes('chat_input')) {
      surfaces.push('chat_input')
    }
    if (focusedSurface === 'document_editor') {
      surfaces.push('document_editor')
    }
    if (focusedSurface === 'browser_form') {
      surfaces.push('browser_form')
    }
    const terminalRecent =
      lastTerminalKeystrokeAt !== null && now - lastTerminalKeystrokeAt < terminalWindowMs
    if (terminalRecent) {
      surfaces.push('terminal_pty')
    }
    const next: GlobalComposingState = {
      active: surfaces.length > 0,
      surfaces,
      lastKeystrokeAt,
      updatedAt: now
    }
    const changed = !sameComposingState(state, next)
    state = next
    currentGlobalComposingState = next
    if (changed) {
      options?.onStateChange?.(next)
    }
    return next
  }

  return {
    recordFocusIn: (target, now = Date.now()) => {
      focusedSurface = classifyComposingSurface(target)
      return compute(now)
    },
    recordFocusOut: (nextTarget, now = Date.now()) => {
      focusedSurface = classifyComposingSurface(nextTarget)
      if (!focusedSurface) {
        imeComposing = false
      }
      return compute(now)
    },
    recordKeystroke: (target, now = Date.now()) => {
      const surface = classifyComposingSurface(target) ?? focusedSurface
      if (surface) {
        focusedSurface = surface
        lastKeystrokeAt = now
        if (surface === 'terminal_pty') {
          lastTerminalKeystrokeAt = now
        }
      }
      return compute(now)
    },
    recordCompositionStart: (target, now = Date.now()) => {
      focusedSurface = classifyComposingSurface(target) ?? 'chat_input'
      imeComposing = true
      lastKeystrokeAt = now
      return compute(now)
    },
    recordCompositionEnd: (target, now = Date.now()) => {
      imeComposing = false
      focusedSurface = classifyComposingSurface(target) ?? focusedSurface
      return compute(now)
    },
    recordTerminalPtyInput: (now = Date.now()) => {
      focusedSurface = 'terminal_pty'
      lastKeystrokeAt = now
      lastTerminalKeystrokeAt = now
      return compute(now)
    },
    recompute: (now = Date.now()) => compute(now),
    getState: () => state
  }
}

async function defaultReportComposingState(state: GlobalComposingState): Promise<void> {
  await callRuntimeRpc(LOCAL_RUNTIME, 'harness.attention.reportComposing', state).catch(
    () => undefined
  )
}

/** Tracks user typing/composing across chat, Monaco/doc editors, terminal PTY (<4s), and browser forms, reporting to main. */
export function useGlobalUserComposing(options?: {
  reportState?: (state: GlobalComposingState) => void | Promise<void>
}): GlobalComposingState {
  const [state, setState] = useState<GlobalComposingState>(() => readCurrentGlobalComposingState())
  const reportState = options?.reportState ?? defaultReportComposingState

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return
    }
    let terminalDecayTimer: ReturnType<typeof setTimeout> | null = null
    const tracker = createGlobalComposingTracker({
      onStateChange: (next) => {
        setState(next)
        void reportState(next)
      }
    })
    const scheduleTerminalDecay = (): void => {
      if (terminalDecayTimer) {
        clearTimeout(terminalDecayTimer)
      }
      terminalDecayTimer = setTimeout(() => {
        terminalDecayTimer = null
        tracker.recompute(Date.now())
      }, TERMINAL_PTY_COMPOSING_WINDOW_MS + 25)
    }

    const onFocusIn = (event: FocusEvent): void => {
      tracker.recordFocusIn(event.target, Date.now())
    }
    const onFocusOut = (event: FocusEvent): void => {
      tracker.recordFocusOut(event.relatedTarget, Date.now())
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const next = tracker.recordKeystroke(event.target, Date.now())
      if (next.surfaces.includes('terminal_pty')) {
        scheduleTerminalDecay()
      }
    }
    const onInput = (event: Event): void => {
      tracker.recordKeystroke(event.target, Date.now())
    }
    const onCompositionStart = (event: CompositionEvent): void => {
      tracker.recordCompositionStart(event.target, Date.now())
    }
    const onCompositionEnd = (event: CompositionEvent): void => {
      tracker.recordCompositionEnd(event.target, Date.now())
    }
    const onWindowBlur = (): void => {
      tracker.recordFocusOut(null, Date.now())
    }
    const reportInactive = (): void => {
      const cleared: GlobalComposingState = {
        active: false,
        surfaces: [],
        lastKeystrokeAt: null,
        updatedAt: Date.now()
      }
      currentGlobalComposingState = cleared
      void reportState(cleared)
    }
    const stopKeepalive = installWindowVisibilityInterval({
      intervalMs: COMPOSING_KEEPALIVE_INTERVAL_MS,
      run: () => {
        if (!tracker.getState().active) {
          return
        }
        const next = tracker.recompute(Date.now())
        if (next.active) {
          void reportState(next)
        }
      }
    })

    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('input', onInput, true)
    document.addEventListener('compositionstart', onCompositionStart, true)
    document.addEventListener('compositionend', onCompositionEnd, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('beforeunload', reportInactive)
    return () => {
      if (terminalDecayTimer) {
        clearTimeout(terminalDecayTimer)
      }
      stopKeepalive()
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('compositionstart', onCompositionStart, true)
      document.removeEventListener('compositionend', onCompositionEnd, true)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('beforeunload', reportInactive)
      reportInactive()
    }
  }, [reportState])

  return state
}
