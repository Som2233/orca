import type { VirtualItem } from '@tanstack/react-virtual'

const VIEWPORT_MARGIN_PX = 24

export type StickyDockCandidate = {
  itemUid: string
  questionId: string | null
  summary: string
  slotIndex: number | null
  lastActivityAt: number
}

export type OffscreenDecisionCard = StickyDockCandidate & {
  direction: 'up' | 'down'
}

export type StickyDockViewportSample = {
  scrollTop: number
  clientHeight: number
  virtualItems: readonly Pick<VirtualItem, 'index' | 'start' | 'end'>[]
  unanchoredRects?: ReadonlyMap<string, { top: number; bottom: number }>
  viewportRect?: { top: number; bottom: number } | null
}

/** Pure visibility & direction calculation for offscreen active decision cards. */
export function computeOffscreenDecisionCards(
  candidates: readonly StickyDockCandidate[],
  sample: StickyDockViewportSample
): OffscreenDecisionCard[] {
  const { scrollTop, clientHeight, virtualItems, unanchoredRects, viewportRect } = sample
  const visibleTop = scrollTop + VIEWPORT_MARGIN_PX
  const visibleBottom = scrollTop + clientHeight - VIEWPORT_MARGIN_PX
  const firstVirtualIndex = virtualItems[0]?.index ?? Number.POSITIVE_INFINITY
  const lastVirtualIndex = virtualItems.at(-1)?.index ?? -1

  const offscreen: OffscreenDecisionCard[] = []
  for (const candidate of candidates) {
    if (candidate.slotIndex !== null) {
      const virtual = virtualItems.find((item) => item.index === candidate.slotIndex)
      if (virtual) {
        if (virtual.end > visibleTop && virtual.start < visibleBottom) {
          continue
        }
        offscreen.push({
          ...candidate,
          direction: virtual.end <= visibleTop ? 'up' : 'down'
        })
      } else {
        offscreen.push({
          ...candidate,
          direction:
            candidate.slotIndex < firstVirtualIndex
              ? 'up'
              : candidate.slotIndex > lastVirtualIndex
                ? 'down'
                : 'up'
        })
      }
      continue
    }

    const rect = unanchoredRects?.get(candidate.itemUid)
    if (rect && viewportRect) {
      if (
        rect.bottom > viewportRect.top + VIEWPORT_MARGIN_PX &&
        rect.top < viewportRect.bottom - VIEWPORT_MARGIN_PX
      ) {
        continue
      }
      offscreen.push({
        ...candidate,
        direction: rect.bottom <= viewportRect.top + VIEWPORT_MARGIN_PX ? 'up' : 'down'
      })
      continue
    }

    // Not in loaded slots and not mounted as unanchored yet (lives in older unloaded history).
    offscreen.push({ ...candidate, direction: 'up' })
  }

  return offscreen.sort((a, b) => a.lastActivityAt - b.lastActivityAt)
}

/** Cycles the active index cleanly across `total` cards. */
export function cycleStickyDockIndex(current: number, delta: -1 | 1, total: number): number {
  if (total <= 1) {
    return 0
  }
  return (current + delta + total) % total
}

export function sameOffscreenCards(
  a: readonly OffscreenDecisionCard[],
  b: readonly OffscreenDecisionCard[]
): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.itemUid !== right.itemUid ||
      left.questionId !== right.questionId ||
      left.summary !== right.summary ||
      left.slotIndex !== right.slotIndex ||
      left.lastActivityAt !== right.lastActivityAt ||
      left.direction !== right.direction
    ) {
      return false
    }
  }
  return true
}
