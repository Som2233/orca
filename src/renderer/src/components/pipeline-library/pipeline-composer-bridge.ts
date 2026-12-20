import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import {
  nativeChatComposerDestinationIn,
  nativeChatPrimaryComposerDestinationIn,
  observeNativeChatPrimaryComposerIn
} from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '@/components/native-chat/composer/native-chat-composer-types'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { PipelineEntry } from '../../../../shared/pipeline-library/pipeline-library-types'

export type PipelineLaunchMode = 'insert' | 'dispatch'

export type PipelineLaunchPayload = {
  prompt: string
  mode: PipelineLaunchMode
  pipeline: PipelineEntry
  resolvedValues: Record<string, string>
}

export type PipelineComposerDeliveryResult =
  | { delivered: 'composer'; mode: PipelineLaunchMode; focusComposer?: () => void }
  | { delivered: 'clipboard'; mode: PipelineLaunchMode }
  | { delivered: 'none'; mode: PipelineLaunchMode }

export type DeliverPipelinePromptOptions = {
  /** Max time to wait for overlays to close and the workbench/composer to become interactive. */
  waitForReadyTimeoutMs?: number
  /** Skip closing store-managed overlays (useful for isolated tests). */
  closeOverlays?: () => void
}

const DEFAULT_WAIT_FOR_READY_MS = 400

async function copyPromptToClipboard(prompt: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false
  }
  try {
    await navigator.clipboard.writeText(prompt)
    return true
  } catch {
    return false
  }
}

function closeActiveOverlays(): void {
  try {
    const state = useAppStore.getState()
    if (state.activeView !== 'terminal') {
      returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
    }
    if (state.agentDashboardDrawerOpen) {
      appStoreActions.setAgentDashboardDrawerOpen(false)
    }
    if (state.activeModal) {
      appStoreActions.closeModal()
    }
  } catch {
    // Minimal test environments may not hydrate the full app store.
  }
}

function isElementHiddenOrInert(element: HTMLElement): boolean {
  if (
    element.hidden ||
    element.hasAttribute('inert') ||
    element.classList.contains('hidden') ||
    element.closest('[hidden], [inert]') !== null
  ) {
    return true
  }
  return false
}

function isWorkbenchReady(root: HTMLElement): boolean {
  const workbench = root.querySelector<HTMLElement>('[data-terminal-workbench-container]')
  if (!workbench) {
    return true
  }
  return !isElementHiddenOrInert(workbench)
}

function findReadyComposerDestination(root: HTMLElement): {
  handle: NativeChatComposerHandle
  element: HTMLElement
} | null {
  if (!isWorkbenchReady(root)) {
    return null
  }
  const primary = nativeChatPrimaryComposerDestinationIn(root)
  if (primary && !isElementHiddenOrInert(primary.element) && primary.handle.acceptsText()) {
    return primary
  }
  const shown = nativeChatComposerDestinationIn(root)
  if (shown && !isElementHiddenOrInert(shown.element) && shown.handle.acceptsText()) {
    return shown
  }
  return null
}

function waitForReadyComposerDestination(
  root: HTMLElement,
  timeoutMs: number
): Promise<{ handle: NativeChatComposerHandle; element: HTMLElement } | null> {
  const immediate = findReadyComposerDestination(root)
  if (immediate) {
    return Promise.resolve(immediate)
  }
  if (timeoutMs <= 0) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    let settled = false
    let observer: MutationObserver | null = null
    let stopPrimaryWatch: (() => void) | null = null
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null

    const finish = (
      result: { handle: NativeChatComposerHandle; element: HTMLElement } | null
    ): void => {
      if (settled) {
        return
      }
      settled = true
      observer?.disconnect()
      stopPrimaryWatch?.()
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer)
      }
      resolve(result)
    }

    const check = (): void => {
      const ready = findReadyComposerDestination(root)
      if (ready) {
        finish(ready)
      }
    }

    stopPrimaryWatch = observeNativeChatPrimaryComposerIn(root, check)
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(check)
      observer.observe(root, {
        attributes: true,
        attributeFilter: ['hidden', 'inert', 'class'],
        childList: true,
        subtree: true
      })
    }
    deadlineTimer = setTimeout(() => {
      finish(findReadyComposerDestination(root))
    }, timeoutMs)
  })
}

export async function deliverPipelinePromptToComposer(
  prompt: string,
  mode: PipelineLaunchMode,
  options: DeliverPipelinePromptOptions = {}
): Promise<PipelineComposerDeliveryResult> {
  if (typeof document !== 'undefined' && document.body) {
    const closeOverlays = options.closeOverlays ?? closeActiveOverlays
    closeOverlays()

    const timeoutMs = options.waitForReadyTimeoutMs ?? DEFAULT_WAIT_FOR_READY_MS
    const destination = await waitForReadyComposerDestination(document.body, timeoutMs)

    if (destination) {
      if (mode === 'dispatch') {
        if (typeof destination.handle.submitPrompt === 'function') {
          const accepted = await destination.handle.submitPrompt(prompt)
          if (accepted !== false) {
            return { delivered: 'composer', mode }
          }
        }
      } else {
        destination.handle.appendText(prompt, { glow: true })
        destination.handle.focus({ caretAtEnd: true, glow: true })
        const focusComposer = (): void => {
          const live = findReadyComposerDestination(document.body) ?? destination
          live.handle.focus({ caretAtEnd: true, glow: false })
        }
        return { delivered: 'composer', mode, focusComposer }
      }
    }
  }

  if (await copyPromptToClipboard(prompt)) {
    return { delivered: 'clipboard', mode }
  }
  return { delivered: 'none', mode }
}
