import { useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectKanbanCard,
  ProjectKanbanOverview,
  ProjectKanbanSummary
} from '../../../../shared/project-kanban/project-kanban-types'

const HIDDEN_CARDS_STORAGE_KEY = 'orca.projectKanban.hiddenCardUids.v1'
const LIVE_POLL_INTERVAL_MS = 30_000

const EMPTY_SUMMARY: ProjectKanbanSummary = {
  needsYouCount: 0,
  inProgressCount: 0,
  queuedCount: 0,
  recentDoneCount: 0,
  archivedDoneCount: 0
}

export function readHiddenCardUids(): Set<string> {
  try {
    const raw = window.localStorage.getItem(HIDDEN_CARDS_STORAGE_KEY)
    if (!raw) {
      return new Set()
    }
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? new Set(parsed.filter((entry): entry is string => typeof entry === 'string'))
      : new Set()
  } catch {
    return new Set()
  }
}

export function writeHiddenCardUids(uids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(HIDDEN_CARDS_STORAGE_KEY, JSON.stringify([...uids]))
  } catch {
    // Ignore storage quota errors.
  }
}

export async function runSettled<T>(
  work: () => Promise<T>,
  onFinally: () => void
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, error }
  } finally {
    onFinally()
  }
}

export function applyOptimisticAnswer(
  current: ProjectKanbanOverview | null,
  card: ProjectKanbanCard,
  answerText: string
): ProjectKanbanOverview | null {
  if (!current) {
    return current
  }
  return {
    ...current,
    cards: current.cards.map((entry) =>
      entry.uid === card.uid
        ? {
            ...entry,
            column: 'in_progress',
            summary: answerText,
            item: { ...entry.item, status: 'working', question: null }
          }
        : entry
    ),
    summary: {
      ...current.summary,
      needsYouCount: Math.max(0, current.summary.needsYouCount - 1),
      inProgressCount: current.summary.inProgressCount + 1
    }
  }
}

export function applyOptimisticSnooze(
  current: ProjectKanbanOverview | null,
  card: ProjectKanbanCard,
  until: number
): ProjectKanbanOverview | null {
  if (!current) {
    return current
  }
  return {
    ...current,
    cards: current.cards.map((entry) =>
      entry.uid === card.uid
        ? {
            ...entry,
            column: 'queued',
            isSnoozed: true,
            item: { ...entry.item, snoozedUntil: until }
          }
        : entry
    ),
    summary: {
      ...current.summary,
      needsYouCount:
        card.column === 'needs_you'
          ? Math.max(0, current.summary.needsYouCount - 1)
          : current.summary.needsYouCount,
      inProgressCount:
        card.column === 'in_progress'
          ? Math.max(0, current.summary.inProgressCount - 1)
          : current.summary.inProgressCount,
      queuedCount:
        card.column === 'queued' ? current.summary.queuedCount : current.summary.queuedCount + 1
    }
  }
}

export function fetchProjectKanbanOverview(
  includeArchivedDone = false
): Promise<ProjectKanbanOverview> {
  return callRuntimeRpc<ProjectKanbanOverview>(
    { kind: 'local' },
    'projectKanban.getOverview',
    { includeArchivedDone },
    { background: true }
  )
}

export function useProjectKanbanLiveCounts(enabled: boolean): ProjectKanbanSummary {
  const [summary, setSummary] = useState<ProjectKanbanSummary>(EMPTY_SUMMARY)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    if (!enabled) {
      requestSeqRef.current += 1
      return
    }
    let active = true
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const refresh = (): void => {
      const seq = ++requestSeqRef.current
      void fetchProjectKanbanOverview(false)
        .then((overview) => {
          if (active && seq === requestSeqRef.current) {
            setSummary(overview.summary)
          }
        })
        .catch(() => undefined)
    }
    const schedule = (): void => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        refresh()
      }, 400)
    }
    const stopInterval = installWindowVisibilityInterval({
      run: refresh,
      intervalMs: LIVE_POLL_INTERVAL_MS,
      slowWhileUnfocused: true
    })
    const offBots = onBotsChanged(schedule, LOCAL_EXECUTION_HOST_ID)
    return () => {
      active = false
      requestSeqRef.current += 1
      stopInterval()
      offBots()
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
    }
  }, [enabled])

  return enabled ? summary : EMPTY_SUMMARY
}
