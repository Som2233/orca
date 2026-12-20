// Reactive renderer hook deriving a bot's live Open Bot Avatar 6-state without extra RPCs.
import { useCallback, useEffect, useState } from 'react'
import { useBotWaits, useListedBotItemsNeedingOwner } from '@/lib/bot-catalog'
import type { BotRef } from '@/lib/bot-hosts'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { usePublishedBotNeedsYou } from '../bot-needs-you-published'
import {
  DONE_CELEBRATION_WINDOW_MS,
  deriveBotAvatarState,
  deriveBotAvatarStateFromRuntime,
  type BotAvatarMotionState
} from './avatar-motion-state'

type LiveStateBot = BotRef & {
  folderWorkspaceId?: string
  paused?: boolean
}

// Encodes worktree agent state into a primitive string so the store selector never returns a fresh object.
function encodeWorkspaceAgentSignal(
  map: AppState['agentStatusByPaneKey'],
  workspaceId: string
): string {
  const entries = map.projection.entries(workspaceId, map)
  if (entries.length === 0) {
    return 'idle'
  }
  const { state, lastCompletedAt } = deriveBotAvatarStateFromRuntime({
    entries,
    nowMs: lastCompletedAtSentinel(entries)
  })
  if (state === 'blocked' || state === 'working' || state === 'thinking') {
    return state
  }
  return lastCompletedAt !== null ? `done:${lastCompletedAt}` : 'idle'
}

function lastCompletedAtSentinel(
  entries: readonly { turnEndedAt?: number; updatedAt: number }[]
): number {
  let latest = 0
  for (const entry of entries) {
    const ts = entry.turnEndedAt ?? entry.updatedAt
    if (ts > latest) {
      latest = ts
    }
  }
  return latest
}

export function useBotAvatarLiveState(
  bot: LiveStateBot,
  overrideState?: BotAvatarMotionState
): BotAvatarMotionState {
  const liveEnabled = overrideState === undefined
  const workspaceId =
    liveEnabled && bot.folderWorkspaceId ? folderWorkspaceKey(bot.folderWorkspaceId) : null

  const selectSignal = useCallback(
    (map: AppState['agentStatusByPaneKey']): string =>
      workspaceId ? encodeWorkspaceAgentSignal(map, workspaceId) : 'idle',
    [workspaceId]
  )
  const agentSignal = useAppStoreKeyWhen(
    workspaceId !== null,
    'agentStatusByPaneKey',
    selectSignal,
    'idle'
  )
  const listedNeedsYou = useListedBotItemsNeedingOwner(liveEnabled ? bot : null)
  const publishedNeedsYou = usePublishedBotNeedsYou(bot)
  const waits = useBotWaits(bot)

  const completedAt = agentSignal.startsWith('done:')
    ? Number(agentSignal.slice('done:'.length))
    : null
  const [celebratingAt, setCelebratingAt] = useState<number | null>(null)

  useEffect(() => {
    if (!liveEnabled || completedAt === null || !Number.isFinite(completedAt)) {
      setCelebratingAt(null)
      return
    }
    const elapsed = Date.now() - completedAt
    if (elapsed < 0 || elapsed >= DONE_CELEBRATION_WINDOW_MS) {
      setCelebratingAt(null)
      return
    }
    setCelebratingAt(completedAt)
    const timer = window.setTimeout(
      () => {
        setCelebratingAt((current) => (current === completedAt ? null : current))
      },
      DONE_CELEBRATION_WINDOW_MS - elapsed + 20
    )
    return () => window.clearTimeout(timer)
  }, [liveEnabled, completedAt])

  if (!liveEnabled) {
    return overrideState
  }

  const needsYouCount = Math.max(listedNeedsYou ?? 0, publishedNeedsYou ?? 0)
  return deriveBotAvatarState({
    paused: bot.paused === true,
    needsYouCount,
    hasBlocked: agentSignal === 'blocked',
    isWorking: agentSignal === 'working',
    isThinking: agentSignal === 'thinking',
    hasWaiting: waits.length > 0,
    lastCompletedAt: celebratingAt,
    nowMs: celebratingAt ?? undefined
  })
}
