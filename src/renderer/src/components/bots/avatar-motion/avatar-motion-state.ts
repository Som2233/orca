// Pure Open Bot Avatar 6-state derivation from Orca live runtime signals.
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'

export const BOT_AVATAR_MOTION_STATES = [
  'idle',
  'thinking',
  'working',
  'waiting',
  'blocked',
  'done'
] as const

export type BotAvatarMotionState = (typeof BOT_AVATAR_MOTION_STATES)[number]

/** Duration after a completed turn during which the avatar shows the celebratory `done` state. */
export const DONE_CELEBRATION_WINDOW_MS = 5000

export const STATE_EXPRESSION_MAP: Record<BotAvatarMotionState, string | null> = {
  idle: null,
  thinking: 'thinking',
  working: 'focus',
  waiting: 'sleepy',
  blocked: 'wide',
  done: 'happy'
}

export type BotAvatarLiveSignals = {
  paused?: boolean
  needsYouCount?: number
  hasBlocked?: boolean
  hasFailed?: boolean
  isThinking?: boolean
  isWorking?: boolean
  hasWaiting?: boolean
  lastCompletedAt?: number | null
  nowMs?: number
}

/** Pure priority resolver mapping Orca runtime signals to the 6 Open Bot Avatar states. */
export function deriveBotAvatarState(signals: BotAvatarLiveSignals): BotAvatarMotionState {
  if ((signals.needsYouCount ?? 0) > 0 || signals.hasBlocked || signals.hasFailed) {
    return 'blocked'
  }
  if (signals.paused) {
    return 'idle'
  }
  if (signals.isWorking) {
    return 'working'
  }
  if (signals.isThinking) {
    return 'thinking'
  }
  if (signals.hasWaiting) {
    return 'waiting'
  }
  if (signals.lastCompletedAt != null && Number.isFinite(signals.lastCompletedAt)) {
    const now = signals.nowMs ?? Date.now()
    const elapsed = now - signals.lastCompletedAt
    if (elapsed >= 0 && elapsed < DONE_CELEBRATION_WINDOW_MS) {
      return 'done'
    }
  }
  return 'idle'
}

export type BotAgentEntriesInput = {
  entries: readonly AgentStatusEntry[]
  needsYouCount?: number
  waitCount?: number
  paused?: boolean
  nowMs?: number
}

/** Extracts OBA 6-state signals from a bot workspace's live AgentStatusEntry list plus item/wait counts. */
export function deriveBotAvatarStateFromRuntime({
  entries,
  needsYouCount = 0,
  waitCount = 0,
  paused = false,
  nowMs = Date.now()
}: BotAgentEntriesInput): { state: BotAvatarMotionState; lastCompletedAt: number | null } {
  let hasBlocked = false
  let hasFailed = false
  let isWorking = false
  let isThinking = false
  let lastCompletedAt: number | null = null

  for (const entry of entries) {
    if (entry.state === 'blocked' || entry.state === 'waiting') {
      hasBlocked = true
      continue
    }
    const verdict = agentVerdictDisplayMark(entry)
    if (verdict === 'failed') {
      hasFailed = true
      continue
    }
    if (entry.state === 'working') {
      const hasActiveToolOrOutput =
        Boolean(entry.toolName) ||
        Boolean(entry.lastAssistantMessage && entry.lastAssistantMessage.trim().length > 0) ||
        entry.workingMode === 'monitoring'
      if (hasActiveToolOrOutput) {
        isWorking = true
      } else {
        isThinking = true
      }
      continue
    }
    if (entry.state === 'done' && !entry.sessionBoundary && !entry.interrupted) {
      const completedAt = entry.turnEndedAt ?? entry.updatedAt
      if (
        Number.isFinite(completedAt) &&
        (lastCompletedAt === null || completedAt > lastCompletedAt)
      ) {
        lastCompletedAt = completedAt
      }
    }
  }

  return {
    state: deriveBotAvatarState({
      paused,
      needsYouCount,
      hasBlocked,
      hasFailed,
      isWorking,
      isThinking,
      hasWaiting: waitCount > 0,
      lastCompletedAt,
      nowMs
    }),
    lastCompletedAt
  }
}
