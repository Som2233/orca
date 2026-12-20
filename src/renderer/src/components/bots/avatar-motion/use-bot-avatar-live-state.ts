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

const MAX_REMOTE_CLOCK_SKEW_MS = 30_000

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

/** Computes remaining celebration window while tolerating slight remote-host clock lead. */
export function computeDoneCelebrationRemainingMs(completedAt: number, nowMs: number): number {
  const rawElapsed = nowMs - completedAt
  if (rawElapsed < -MAX_REMOTE_CLOCK_SKEW_MS || rawElapsed >= DONE_CELEBRATION_WINDOW_MS) {
    return 0
  }
  const clampedElapsed = Math.max(0, rawElapsed)
  return DONE_CELEBRATION_WINDOW_MS - clampedElapsed
}

export function useBotAvatarLiveState(bot: LiveStateBot): BotAvatarMotionState {
  const workspaceId = bot.folderWorkspaceId ? folderWorkspaceKey(bot.folderWorkspaceId) : null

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
  const listedNeedsYou = useListedBotItemsNeedingOwner(bot)
  const publishedNeedsYou = usePublishedBotNeedsYou(bot)
  const waits = useBotWaits(bot)

  const completedAt = agentSignal.startsWith('done:')
    ? Number(agentSignal.slice('done:'.length))
    : null
  const [celebratingAt, setCelebratingAt] = useState<number | null>(null)

  useEffect(() => {
    if (completedAt === null || !Number.isFinite(completedAt)) {
      setCelebratingAt(null)
      return
    }
    const remaining = computeDoneCelebrationRemainingMs(completedAt, Date.now())
    if (remaining <= 0) {
      setCelebratingAt(null)
      return
    }
    setCelebratingAt(completedAt)
    const timer = window.setTimeout(() => {
      setCelebratingAt((current) => (current === completedAt ? null : current))
    }, remaining + 20)
    return () => window.clearTimeout(timer)
  }, [completedAt])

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
