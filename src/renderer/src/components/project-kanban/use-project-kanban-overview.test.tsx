// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { ProjectKanbanOverview } from '../../../../shared/project-kanban/project-kanban-types'
import { useProjectKanbanLiveCounts } from './project-kanban-live-counts'
import { useProjectKanbanOverview } from './use-project-kanban-overview'

const callRuntimeRpcMock = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeOverview(
  includeArchivedDone: boolean,
  needsYouCount: number,
  inProgressCount = 0
): ProjectKanbanOverview {
  return {
    generatedAt: Date.now(),
    includeArchivedDone,
    projects: [],
    bots: [],
    cards: [],
    summary: {
      needsYouCount,
      inProgressCount,
      queuedCount: 0,
      recentDoneCount: includeArchivedDone ? 3 : 1,
      archivedDoneCount: 2
    }
  }
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('useProjectKanbanOverview and useProjectKanbanLiveCounts async ordering', () => {
  it('re-fetches with latest ref-synced includeArchivedDone and discards stale in-flight response', async () => {
    const first = createDeferred<ProjectKanbanOverview>()
    const second = createDeferred<ProjectKanbanOverview>()

    callRuntimeRpcMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { result, rerender } = renderHook(
      ({ includeArchivedDone }: { includeArchivedDone: boolean }) =>
        useProjectKanbanOverview(includeArchivedDone),
      { initialProps: { includeArchivedDone: false } }
    )

    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'projectKanban.getOverview',
      { includeArchivedDone: false },
      { background: true }
    )

    // Toggle Show >24h Archived while the initial request is still in flight.
    rerender({ includeArchivedDone: true })

    // Resolve the stale first request; its response must be discarded and the loop must fetch with `true`.
    await act(async () => {
      first.resolve(makeOverview(false, 9))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    })
    expect(callRuntimeRpcMock).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'projectKanban.getOverview',
      { includeArchivedDone: true },
      { background: true }
    )
    // Stale overview with includeArchivedDone: false was never committed.
    expect(result.current.overview).toBeNull()

    await act(async () => {
      second.resolve(makeOverview(true, 2))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(result.current.overview?.includeArchivedDone).toBe(true)
      expect(result.current.overview?.summary.recentDoneCount).toBe(3)
      expect(result.current.loading).toBe(false)
    })
  })

  it('discards out-of-order stale responses in useProjectKanbanLiveCounts', async () => {
    vi.useFakeTimers()
    const slowFirst = createDeferred<ProjectKanbanOverview>()
    const fastSecond = createDeferred<ProjectKanbanOverview>()

    callRuntimeRpcMock
      .mockReturnValueOnce(slowFirst.promise)
      .mockReturnValueOnce(fastSecond.promise)

    const { result } = renderHook(() => useProjectKanbanLiveCounts(true))
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

    // Trigger a newer debounced refresh via bots-changed event while first is still pending.
    act(() => {
      emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID)
      vi.advanceTimersByTime(450)
    })
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)

    // Newer request resolves first with fresh counts.
    await act(async () => {
      fastSecond.resolve(makeOverview(false, 5, 4))
      await Promise.resolve()
    })
    expect(result.current.needsYouCount).toBe(5)
    expect(result.current.inProgressCount).toBe(4)

    // Older slow request resolves second with stale counts; sequence guard must discard it.
    await act(async () => {
      slowFirst.resolve(makeOverview(false, 1, 0))
      await Promise.resolve()
    })
    expect(result.current.needsYouCount).toBe(5)
    expect(result.current.inProgressCount).toBe(4)
  })
})
