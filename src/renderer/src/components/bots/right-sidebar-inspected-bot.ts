// Lightweight external store for inspecting a sub-bot in the right sidebar without switching the center Primary Bot chat.
import { useSyncExternalStore } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { isBotPrimary } from '#shared/bots/bot-primary'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { useBotForWorkspace } from './bot-workspace'

export type InspectedRightSidebarBotRef = {
  readonly botId: string
  readonly hostId: ExecutionHostId
}

let inspectedBot: InspectedRightSidebarBotRef | null = null
const listeners = new Set<() => void>()
let stopAutoClearSub: (() => void) | null = null

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** True only when the main center pane is in `terminal` view on the Primary Bot's workspace. */
export function isPrimaryBotWorkspaceActive(
  state: Pick<AppState, 'activeView' | 'activeWorktreeId' | 'primaryBotId'>,
  bots: readonly Bot[] = readBots()
): boolean {
  if (state.activeView !== 'terminal' || !state.activeWorktreeId || !state.primaryBotId) {
    return false
  }
  const primary = bots.find((candidate) => isBotPrimary(state.primaryBotId, candidate)) ?? null
  if (!primary) {
    return false
  }
  return (
    physicalWorkspaceOf(state.activeWorktreeId) === folderWorkspaceKey(primary.folderWorkspaceId)
  )
}

function detachAutoClearSubscription(): void {
  stopAutoClearSub?.()
  stopAutoClearSub = null
}

const AUTO_CLEAR_KEYS = ['activeView', 'activeWorktreeId', 'primaryBotId'] as const

function ensureAutoClearSubscription(): void {
  if (stopAutoClearSub) {
    return
  }
  stopAutoClearSub = subscribeAppStoreKeys(AUTO_CLEAR_KEYS, () => {
    if (inspectedBot === null) {
      return
    }
    if (!isPrimaryBotWorkspaceActive(useAppStore.getState())) {
      clearInspectedRightSidebarBot()
    }
  })
}

export function subscribeInspectedRightSidebarBot(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getInspectedRightSidebarBotRef(): InspectedRightSidebarBotRef | null {
  return inspectedBot
}

export function setInspectedRightSidebarBot(ref: InspectedRightSidebarBotRef | null): void {
  if (inspectedBot?.botId === ref?.botId && inspectedBot?.hostId === ref?.hostId) {
    return
  }
  inspectedBot = ref ? { botId: ref.botId, hostId: ref.hostId } : null
  if (inspectedBot) {
    ensureAutoClearSubscription()
  } else {
    detachAutoClearSubscription()
  }
  emit()
}

export function clearInspectedRightSidebarBot(): void {
  if (inspectedBot === null) {
    return
  }
  inspectedBot = null
  detachAutoClearSubscription()
  emit()
}

export function useInspectedRightSidebarBotRef(): InspectedRightSidebarBotRef | null {
  return useSyncExternalStore(
    subscribeInspectedRightSidebarBot,
    getInspectedRightSidebarBotRef,
    getInspectedRightSidebarBotRef
  )
}

/** Reactive check: true only when the center pane is displaying the Primary Bot terminal workspace. */
export function useIsPrimaryConsoleActive(): boolean {
  const activeView = useAppStoreKey('activeView')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const primaryBotId = useAppStoreKey('primaryBotId')
  const workspaceBot = useBotForWorkspace(activeWorktreeId)
  return (
    activeView === 'terminal' && workspaceBot !== null && isBotPrimary(primaryBotId, workspaceBot)
  )
}

/**
 * Resolves the bot displayed in the right sidebar.
 * Sub-bot inspection override applies ONLY while `activeView === 'terminal'` AND the center
 * active workspace is the Primary Bot's workspace; otherwise returns the workspace's own bot
 * (so Git worktrees and full-screen pages are never hijacked by a stale inspected sub-bot).
 */
export function useRightSidebarBot(
  workspaceId: string | null,
  hostId?: ExecutionHostId
): Bot | null {
  const inspectedRef = useInspectedRightSidebarBotRef()
  const activeView = useAppStoreKey('activeView')
  const primaryBotId = useAppStoreKey('primaryBotId')
  const workspaceBot = useBotForWorkspace(workspaceId, hostId)
  const canInspectSubBot =
    inspectedRef !== null &&
    activeView === 'terminal' &&
    workspaceBot !== null &&
    isBotPrimary(primaryBotId, workspaceBot)
  const bots = useBots(canInspectSubBot)
  if (!canInspectSubBot) {
    return workspaceBot
  }
  const matched =
    bots.find(
      (candidate) => candidate.id === inspectedRef.botId && candidate.hostId === inspectedRef.hostId
    ) ?? null
  if (!matched) {
    return workspaceBot
  }
  if (isBotPrimary(primaryBotId, matched) && matched.id === workspaceBot.id) {
    return workspaceBot
  }
  return matched
}
