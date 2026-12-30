// Shared renderer client and reactive store for harness.console.status & harness.console.rotateContext (Module 1).
import { useEffect, useState, useSyncExternalStore } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callBotRpc, ownBotHost } from '@/lib/bot-hosts'
import type { SubBotLiveStateKind } from '#shared/bots/bot-natural-status'

const POLL_INTERVAL_MS = 6_000

export type ConsoleRotationSummaryView = {
  rotatedAt: number
  preservedRulesCount: number
  activeTasks: string[]
  recentHighlights: string[]
}

export type ConsoleContextStatusView = {
  sessionId: string
  estimatedTokens: number
  thresholdTokens: number
  usagePercent: number
  turnCount: number
  maxTurns: number
  autoOrganizeEnabled: boolean
  rulesPreserved: boolean
  activeDelegationsCount: number
  lastRotationSummary: ConsoleRotationSummaryView | null
}

export type ConsoleBotActiveTaskView = {
  id: string
  askId: string | null
  dispatchId: string | null
  chatId: string | null
  title: string | null
  delegatedByPrimary: boolean
  startedAt: number
  state: 'working' | 'auth_challenge' | 'escalated'
  progressText: string | null
  needsVerification: boolean
}

export type ConsoleBotLiveSummaryView = {
  botId: string
  state: SubBotLiveStateKind
  taskTitle: string | null
  progressText: string | null
  activeTasks: ConsoleBotActiveTaskView[]
}

export type PrimaryConsoleStatusView = {
  context: ConsoleContextStatusView | null
  bots: ConsoleBotLiveSummaryView[]
  deferredComposingNoticeCount: number
}

export type PrimaryConsoleRotateOutcome = {
  rotated: boolean
  rootSessionId: string | null
  childSessionId: string | null
  abortedReason: string | null
  summary: ConsoleRotationSummaryView | null
}

export const EMPTY_PRIMARY_CONSOLE_STATUS: PrimaryConsoleStatusView = {
  context: null,
  bots: [],
  deferredComposingNoticeCount: 0
}

let cachedSnapshot: PrimaryConsoleStatusView = EMPTY_PRIMARY_CONSOLE_STATUS
let cachedSessionId: string | undefined
let inflightFetch: Promise<PrimaryConsoleStatusView> | null = null
let activeSubscribers = 0
let stopPollInterval: (() => void) | null = null
const snapshotListeners = new Set<() => void>()

// Local counter incremented whenever a desktop attention reminder is suppressed because the owner is typing.
let localComposingDeferredCount = 0
const composingDeferredListeners = new Set<() => void>()

function emitSnapshot(): void {
  for (const listener of snapshotListeners) {
    listener()
  }
}

function emitComposingDeferred(): void {
  for (const listener of composingDeferredListeners) {
    listener()
  }
}

export function notifyComposingDeferredReminder(): void {
  localComposingDeferredCount += 1
  emitComposingDeferred()
}

export function clearComposingDeferredReminders(): void {
  if (localComposingDeferredCount === 0) {
    return
  }
  localComposingDeferredCount = 0
  emitComposingDeferred()
}

export function getLocalComposingDeferredCount(): number {
  return localComposingDeferredCount
}

export function subscribeComposingDeferredReminders(listener: () => void): () => void {
  composingDeferredListeners.add(listener)
  return () => {
    composingDeferredListeners.delete(listener)
  }
}

export function useLocalComposingDeferredCount(): number {
  return useSyncExternalStore(
    subscribeComposingDeferredReminders,
    getLocalComposingDeferredCount,
    getLocalComposingDeferredCount
  )
}

export function getCachedPrimaryConsoleSnapshot(): PrimaryConsoleStatusView {
  return cachedSnapshot
}

export function setPrimaryConsoleSnapshotForTests(snapshot: PrimaryConsoleStatusView): void {
  cachedSnapshot = snapshot
  emitSnapshot()
}

export async function fetchPrimaryConsoleStatus(
  primarySessionId?: string
): Promise<PrimaryConsoleStatusView> {
  if (primarySessionId !== undefined) {
    cachedSessionId = primarySessionId
  }
  const targetSessionId = primarySessionId ?? cachedSessionId
  if (inflightFetch) {
    return inflightFetch
  }
  const params = targetSessionId ? { primarySessionId: targetSessionId } : {}
  const request = callBotRpc<PrimaryConsoleStatusView>(
    ownBotHost(),
    'harness.console.status',
    params
  )
    .then((next) => {
      cachedSnapshot = next ?? EMPTY_PRIMARY_CONSOLE_STATUS
      emitSnapshot()
      return cachedSnapshot
    })
    .catch(() => cachedSnapshot)
    .finally(() => {
      if (inflightFetch === request) {
        inflightFetch = null
      }
    })
  inflightFetch = request
  return request
}

export async function rotatePrimaryContextNow(
  sessionId: string
): Promise<PrimaryConsoleRotateOutcome> {
  const result = await callBotRpc<PrimaryConsoleRotateOutcome>(
    ownBotHost(),
    'harness.console.rotateContext',
    { sessionId }
  )
  if (result.rotated) {
    await fetchPrimaryConsoleStatus(sessionId)
  }
  return result
}

function ensurePolling(sessionId?: string): () => void {
  if (sessionId && sessionId !== cachedSessionId) {
    cachedSessionId = sessionId
    void fetchPrimaryConsoleStatus(sessionId)
  }
  activeSubscribers += 1
  if (activeSubscribers === 1) {
    void fetchPrimaryConsoleStatus(cachedSessionId)
    stopPollInterval = installWindowVisibilityInterval({
      intervalMs: POLL_INTERVAL_MS,
      slowWhileUnfocused: true,
      run: () => {
        void fetchPrimaryConsoleStatus(cachedSessionId)
      }
    })
  }
  return () => {
    activeSubscribers = Math.max(0, activeSubscribers - 1)
    if (activeSubscribers === 0 && stopPollInterval) {
      stopPollInterval()
      stopPollInterval = null
    }
  }
}

export function subscribePrimaryConsoleSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => {
    snapshotListeners.delete(listener)
  }
}

/** Shared reactive view of `harness.console.status` across left sidebar, top header, and right sidebar. */
export function usePrimaryConsoleSnapshot(primarySessionId?: string): PrimaryConsoleStatusView {
  const snapshot = useSyncExternalStore(
    subscribePrimaryConsoleSnapshot,
    getCachedPrimaryConsoleSnapshot,
    getCachedPrimaryConsoleSnapshot
  )
  useEffect(() => ensurePolling(primarySessionId), [primarySessionId])
  return snapshot
}

/** Helper to trigger a manual refresh after mutations. */
export function usePrimaryConsoleRefresh(): () => Promise<PrimaryConsoleStatusView> {
  const [, setTick] = useState(0)
  return async () => {
    const next = await fetchPrimaryConsoleStatus(cachedSessionId)
    setTick((n) => n + 1)
    return next
  }
}
