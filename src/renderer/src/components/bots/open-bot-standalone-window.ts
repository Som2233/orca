// Opens a sub-bot's live execution process in a real Electron independent window without leaving the Primary Bot chat,
// with a graceful modal fallback on Web/Mobile environments where multi-window APIs are unavailable.
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  claimWindowItem,
  currentWindowKey,
  getWindowOwnershipSnapshot,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { Bot } from '#shared/bot-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type StandaloneBotModalState = {
  bot: Bot
  chatId: string | null
  taskTitle: string | null
  needsVerification: boolean
}

let modalState: StandaloneBotModalState | null = null
const modalListeners = new Set<() => void>()

function emitModal(): void {
  for (const listener of modalListeners) {
    listener()
  }
}

export function subscribeStandaloneBotModal(listener: () => void): () => void {
  modalListeners.add(listener)
  return () => {
    modalListeners.delete(listener)
  }
}

export function getStandaloneBotModalState(): StandaloneBotModalState | null {
  return modalState
}

export function openStandaloneBotModal(state: StandaloneBotModalState): void {
  modalState = state
  emitModal()
}

export function closeStandaloneBotModal(): void {
  if (modalState === null) {
    return
  }
  modalState = null
  emitModal()
}

export function useStandaloneBotModalState(): StandaloneBotModalState | null {
  return useSyncExternalStore(
    subscribeStandaloneBotModal,
    getStandaloneBotModalState,
    getStandaloneBotModalState
  )
}

export function supportsDesktopStandaloneBotWindows(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'
  )
}

export type OpenBotStandaloneWindowOutcome =
  | { mode: 'focused-existing-window' }
  | { mode: 'opened-electron-window' }
  | { mode: 'opened-fallback-modal' }
  | { mode: 'failed'; reason: string }

/**
 * Opens the target bot in an independent window on Desktop Electron (without switching the main window
 * away from the Primary Bot chat), or falls back to a non-destructive standalone modal on Web/Mobile.
 */
export async function openBotStandaloneWindow(input: {
  bot: Bot
  home?: FolderWorkspace | null
  chatId?: string | null
  taskTitle?: string | null
  needsVerification?: boolean
}): Promise<OpenBotStandaloneWindowOutcome> {
  const { bot, chatId = null, taskTitle = null, needsVerification = false } = input
  const resolvedHome =
    input.home ??
    selectFolderWorkspaceOnHost(useAppStore.getState(), bot.folderWorkspaceId, bot.hostId) ??
    null

  if (!supportsDesktopStandaloneBotWindows() || !resolvedHome) {
    openStandaloneBotModal({ bot, chatId, taskTitle, needsVerification })
    return { mode: 'opened-fallback-modal' }
  }

  const homeWorkspaceKey = folderWorkspaceKey(resolvedHome.id)
  const snapshot = getWindowOwnershipSnapshot()
  const thisWindowKey = currentWindowKey()
  const claim: BotWindowClaim = {
    kind: 'bot',
    hostId: bot.hostId,
    homeWorkspaceKey,
    botId: bot.id
  }

  const targetTabId = chatId ? structuredAgentSessionHostTabId(chatId) : null
  const workspaceRef = workspaceRefForRenderer(homeWorkspaceKey, bot.hostId)

  // If this window itself already owns the target bot, focus/activate the target chat in place (no nested window).
  const ownerEntry = snapshot?.claims?.find((entry) =>
    entry.claims.some(
      (item) => item.kind === 'bot' && item.botId === bot.id && item.hostId === bot.hostId
    )
  )
  const existingOwnerKey = ownerEntry?.windowKey ?? null
  if (existingOwnerKey === thisWindowKey) {
    appStoreActions.setActiveWorktree(homeWorkspaceKey)
    if (chatId && targetTabId) {
      const activated = activateStructuredAgentSessionTab({
        worktreeId: homeWorkspaceKey,
        tabId: targetTabId,
        sessionId: chatId,
        flashPane: true
      })
      if (!activated) {
        selectInOwnerWindow(workspaceRef, targetTabId)
      }
    }
    return { mode: 'focused-existing-window' }
  }

  // If another window already owns this bot, focus it and switch directly to the target chatId tab.
  if (
    existingOwnerKey &&
    existingOwnerKey !== thisWindowKey &&
    selectInOwnerWindow(workspaceRef, targetTabId)
  ) {
    return { mode: 'focused-existing-window' }
  }

  try {
    const result = await claimWindowItem(claim, 'new-window', {
      sourceWindowKey: existingOwnerKey ?? thisWindowKey
    })
    if (result.ok) {
      if (targetTabId) {
        selectInOwnerWindow(workspaceRef, targetTabId)
      }
      return { mode: 'opened-electron-window' }
    }
    // If window creation is refused (e.g. environment restriction), fall back cleanly to the modal drawer.
    if (result.code === 'commit_failed') {
      openStandaloneBotModal({ bot, chatId, taskTitle, needsVerification })
      return { mode: 'opened-fallback-modal' }
    }
    const reason = formatBotClaimRefusal(result.code, translate)
    toast.error(reason)
    return { mode: 'failed', reason }
  } catch {
    openStandaloneBotModal({ bot, chatId, taskTitle, needsVerification })
    return {
      mode: 'opened-fallback-modal'
    }
  }
}
