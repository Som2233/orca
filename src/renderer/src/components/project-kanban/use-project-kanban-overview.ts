import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { commentOnBotItem, snoozeBotItems } from '@/components/bots/items/use-bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectKanbanCard,
  ProjectKanbanOverview
} from '../../../../shared/project-kanban/project-kanban-types'
import {
  applyOptimisticAnswer,
  applyOptimisticSnooze,
  fetchProjectKanbanOverview,
  readHiddenCardUids,
  runSettled,
  writeHiddenCardUids
} from './project-kanban-live-counts'

const LIVE_POLL_INTERVAL_MS = 30_000
const CHANGE_DEBOUNCE_MS = 250

export function useProjectKanbanOverview(includeArchivedDone: boolean): {
  overview: ProjectKanbanOverview | null
  loading: boolean
  refreshing: boolean
  error: string | null
  hiddenCardUids: ReadonlySet<string>
  submittingCardUids: ReadonlySet<string>
  refresh: () => Promise<void>
  hideCard: (uid: string) => void
  restoreHiddenCards: () => void
  answerNeedsYouInline: (card: ProjectKanbanCard, answerText: string) => Promise<boolean>
  snoozeCard: (card: ProjectKanbanCard, durationMs: number) => Promise<boolean>
} {
  const [overview, setOverview] = useState<ProjectKanbanOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hiddenCardUids, setHiddenCardUids] = useState<Set<string>>(() => readHiddenCardUids())
  const [submittingCardUids, setSubmittingCardUids] = useState<Set<string>>(() => new Set())
  const inFlightRef = useRef(false)
  const pendingRef = useRef(false)
  const mountedRef = useRef(true)
  const includeArchivedDoneRef = useRef(includeArchivedDone)
  const prevIncludeArchivedDoneRef = useRef(includeArchivedDone)
  const requestSeqRef = useRef(0)

  useLayoutEffect(() => {
    includeArchivedDoneRef.current = includeArchivedDone
  }, [includeArchivedDone])

  const load = useCallback(async (manual = false): Promise<void> => {
    if (inFlightRef.current) {
      pendingRef.current = true
      requestSeqRef.current += 1
      return
    }
    let isManual = manual
    let shouldRun = true
    while (shouldRun) {
      shouldRun = false
      inFlightRef.current = true
      const seq = ++requestSeqRef.current
      if (isManual) {
        setRefreshing(true)
      }
      const outcome = await runSettled(
        () => fetchProjectKanbanOverview(includeArchivedDoneRef.current),
        () => {
          inFlightRef.current = false
          if (mountedRef.current && !pendingRef.current && seq === requestSeqRef.current) {
            setLoading(false)
            setRefreshing(false)
          }
        }
      )
      if (!mountedRef.current) {
        return
      }
      if (seq === requestSeqRef.current) {
        if (outcome.ok) {
          setOverview(outcome.value)
          setError(null)
        } else {
          setError(
            outcome.error instanceof Error
              ? outcome.error.message
              : translate('projectKanban.errors.loadFailed', 'Failed to load project board.')
          )
        }
      }
      if (pendingRef.current) {
        pendingRef.current = false
        isManual = false
        shouldRun = true
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleReload = (): void => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        void load(false)
      }, CHANGE_DEBOUNCE_MS)
    }
    const stopInterval = installWindowVisibilityInterval({
      run: () => void load(false),
      intervalMs: LIVE_POLL_INTERVAL_MS,
      slowWhileUnfocused: true
    })
    const offBots = onBotsChanged(scheduleReload, LOCAL_EXECUTION_HOST_ID)
    return () => {
      mountedRef.current = false
      requestSeqRef.current += 1
      stopInterval()
      offBots()
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
    }
  }, [load])

  useEffect(() => {
    if (prevIncludeArchivedDoneRef.current === includeArchivedDone) {
      return
    }
    prevIncludeArchivedDoneRef.current = includeArchivedDone
    void load(false)
  }, [includeArchivedDone, load])

  useEffect(() => {
    writeHiddenCardUids(hiddenCardUids)
  }, [hiddenCardUids])

  const hideCard = useCallback((uid: string) => {
    setHiddenCardUids((prev) => {
      const next = new Set(prev)
      next.add(uid)
      return next
    })
  }, [])

  const restoreHiddenCards = useCallback(() => {
    setHiddenCardUids(new Set())
  }, [])

  const markSubmitting = useCallback((uid: string, busy: boolean) => {
    setSubmittingCardUids((prev) => {
      const next = new Set(prev)
      if (busy) {
        next.add(uid)
      } else {
        next.delete(uid)
      }
      return next
    })
  }, [])

  const answerNeedsYouInline = useCallback(
    async (card: ProjectKanbanCard, answerText: string): Promise<boolean> => {
      const trimmed = answerText.trim()
      if (!trimmed) {
        return false
      }
      const previous = overview
      markSubmitting(card.uid, true)
      setOverview((current) => applyOptimisticAnswer(current, card, trimmed))
      const outcome = await runSettled(
        () =>
          commentOnBotItem(
            { hostId: LOCAL_EXECUTION_HOST_ID, id: card.ownerBotId },
            card.uid,
            trimmed,
            [],
            undefined,
            card.item.question?.eventId
          ),
        () => {
          if (mountedRef.current) {
            markSubmitting(card.uid, false)
          }
        }
      )
      if (outcome.ok) {
        void load(false)
        return true
      }
      if (mountedRef.current && previous) {
        setOverview(previous)
      }
      toast.error(
        outcome.error instanceof Error
          ? outcome.error.message
          : translate('projectKanban.errors.sendResponseFailed', 'Failed to send response.')
      )
      return false
    },
    [overview, markSubmitting, load]
  )

  const snoozeCard = useCallback(
    async (card: ProjectKanbanCard, durationMs: number): Promise<boolean> => {
      const until = Date.now() + durationMs
      const previous = overview
      markSubmitting(card.uid, true)
      setOverview((current) => applyOptimisticSnooze(current, card, until))
      const outcome = await runSettled(
        () =>
          snoozeBotItems(
            { hostId: LOCAL_EXECUTION_HOST_ID, id: card.ownerBotId },
            [{ uid: card.uid, othersLastEventId: card.item.othersLastEventId }],
            until
          ),
        () => {
          if (mountedRef.current) {
            markSubmitting(card.uid, false)
          }
        }
      )
      if (outcome.ok) {
        void load(false)
        return true
      }
      if (mountedRef.current && previous) {
        setOverview(previous)
      }
      toast.error(
        outcome.error instanceof Error
          ? outcome.error.message
          : translate('projectKanban.errors.snoozeFailed', 'Failed to snooze item.')
      )
      return false
    },
    [overview, markSubmitting, load]
  )

  return {
    overview,
    loading,
    refreshing,
    error,
    hiddenCardUids,
    submittingCardUids,
    refresh: () => load(true),
    hideCard,
    restoreHiddenCards,
    answerNeedsYouInline,
    snoozeCard
  }
}
