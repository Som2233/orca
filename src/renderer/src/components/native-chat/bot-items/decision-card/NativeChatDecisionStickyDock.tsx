import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBotNeedsYouItems } from '@/components/activity/inbox/use-bot-needs-you-items'
import { resolveDecisionCardChatTarget } from '@/components/bots/items/decision-card-chat-target'
import type { BotDecisionCardTarget } from '@/lib/agent-session/open/bot-link-item-target'
import type { Bot } from '../../../../../../shared/bot-types'
import { botItemQuestionLine } from '../../../../../../shared/bots/bot-item-ask'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatComposerDecisionDockSlot } from '../../composer/tray/NativeChatComposerTrayStack'
import { getLiveItem, liveItemKey, subscribeLiveReadCache } from '../bot-item-live-cache'
import { isBotAskedItemWaiting } from '../bot-item-live-read'
import {
  isDecisionCardSubmittingByUid,
  subscribeAllDecisionCardDrafts
} from './use-decision-card-draft'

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

function useLiveReadVersion(): number {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const stopCache = subscribeLiveReadCache(() => setVersion((n) => n + 1))
    const stopDrafts = subscribeAllDecisionCardDrafts(() => setVersion((n) => n + 1))
    return () => {
      stopCache()
      stopDrafts()
    }
  }, [])
  return version
}

function StickyDockBar({
  offscreenCards,
  cursorIndex,
  onStep,
  onJump
}: {
  offscreenCards: readonly OffscreenDecisionCard[]
  cursorIndex: number
  onStep: (delta: -1 | 1) => void
  onJump: (card: OffscreenDecisionCard) => void
}): React.JSX.Element {
  const t = useTranslate()
  const safeIndex = Math.min(cursorIndex, offscreenCards.length - 1)
  const active = offscreenCards[safeIndex]!
  const total = offscreenCards.length
  const label =
    total === 1
      ? t('components.native-chat.decisionDock.singleLabel', 'Decision needed: {{summary}}', {
          summary: active.summary
        })
      : t(
          'components.native-chat.decisionDock.multiLabel',
          'Decision needed ({{current}}/{{total}}): {{summary}}',
          {
            current: safeIndex + 1,
            total,
            summary: active.summary
          }
        )
  const scrollLabel =
    active.direction === 'down'
      ? t('components.native-chat.decisionDock.scrollToCardDown', 'Scroll to card ↓')
      : t('components.native-chat.decisionDock.scrollToCardUp', 'Scroll to card ↑')

  return (
    <div
      data-composer-tray-row=""
      data-native-chat-decision-dock=""
      className="flex min-h-9 items-center gap-2 border-b border-border/60 px-3 py-1.5 text-xs last:border-b-0"
    >
      <button
        type="button"
        onClick={() => onJump(active)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
        <span className="min-w-0 flex-1 truncate font-medium text-chat-foreground-strong">
          {label}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1 [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring">
        {total > 1 ? (
          <>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t(
                'components.native-chat.decisionDock.previousCard',
                'Previous pending decision'
              )}
              onClick={() => onStep(-1)}
            >
              <ChevronUp className="size-3.5" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t(
                'components.native-chat.decisionDock.nextCard',
                'Next pending decision'
              )}
              onClick={() => onStep(1)}
            >
              <ChevronDown className="size-3.5" aria-hidden />
            </Button>
          </>
        ) : null}
        <Button type="button" variant="ghost" size="xs" onClick={() => onJump(active)}>
          <span className="font-medium text-agent-question-text">{scrollLabel}</span>
        </Button>
      </div>
    </div>
  )
}

export function NativeChatDecisionStickyDock({
  bot,
  sessionId,
  slots,
  virtualItems,
  scrollRef,
  onJumpToDecisionCard,
  inline = false
}: {
  bot: Bot | null
  sessionId: string | null
  slots: readonly NativeChatTranscriptSlot[]
  virtualItems: readonly VirtualItem[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  onJumpToDecisionCard: (card: BotDecisionCardTarget) => void
  inline?: boolean
}): React.JSX.Element | null {
  const traySlot = useNativeChatComposerDecisionDockSlot()
  const needsYou = useBotNeedsYouItems(bot)
  const liveVersion = useLiveReadVersion()
  const [scrollTick, setScrollTick] = useState(0)
  const [cursorIndex, setCursorIndex] = useState<number | null>(null)

  // Listen to scroll and viewport resize only when this chat is a bot chat.
  useEffect(() => {
    const root = scrollRef.current
    if (!bot || !sessionId || !root) {
      return
    }
    const bump = (): void => setScrollTick((n) => n + 1)
    root.addEventListener('scroll', bump, { passive: true })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(bump)
      observer.observe(root)
    }
    return () => {
      root.removeEventListener('scroll', bump)
      observer?.disconnect()
    }
  }, [bot, scrollRef, sessionId])

  // Collect all active pending decision cards in this conversation (slotted + unanchored/unloaded).
  const candidates = useMemo<StickyDockCandidate[]>(() => {
    void liveVersion
    if (!bot || !sessionId) {
      return []
    }
    const byUid = new Map<string, StickyDockCandidate>()
    const needsYouItemsByUid = new Map(
      (needsYou.read?.items ?? []).map((item) => [item.uid, item] as const)
    )

    slots.forEach((slot, slotIndex) => {
      if (slot.kind !== 'message' || !slot.needsYou?.length) {
        return
      }
      const ownerBotId = slot.message.botItemNote?.owner?.botId ?? bot.id
      const itemBot = { hostId: bot.hostId, id: ownerBotId }
      for (const asked of slot.needsYou) {
        if (isDecisionCardSubmittingByUid(asked.uid)) {
          continue
        }
        const live =
          getLiveItem(liveItemKey(itemBot, asked.uid)) ?? needsYouItemsByUid.get(asked.uid)
        if (!live) {
          continue
        }
        if (!isBotAskedItemWaiting(asked, live)) {
          continue
        }
        const summary =
          live.question?.gist ||
          botItemQuestionLine(live.question?.text || asked.question) ||
          live.title
        byUid.set(asked.uid, {
          itemUid: asked.uid,
          questionId: asked.questionId ?? live.waitingAsk ?? live.question?.eventId ?? null,
          summary,
          slotIndex,
          lastActivityAt: live.lastActivityAt
        })
      }
    })

    for (const item of needsYou.read?.items ?? []) {
      if (item.status !== 'needs_you' || byUid.has(item.uid)) {
        continue
      }
      if (isDecisionCardSubmittingByUid(item.uid)) {
        continue
      }
      const target = resolveDecisionCardChatTarget(bot, item)
      if (target.sessionId !== sessionId) {
        continue
      }
      const summary =
        item.question?.gist ||
        (item.question?.text ? botItemQuestionLine(item.question.text) : '') ||
        item.title
      byUid.set(item.uid, {
        itemUid: item.uid,
        questionId: item.waitingAsk ?? item.question?.eventId ?? null,
        summary,
        slotIndex: null,
        lastActivityAt: item.lastActivityAt
      })
    }

    return [...byUid.values()]
  }, [bot, liveVersion, needsYou.read?.items, sessionId, slots])

  // Snapshot scroll metrics reactively when scrollTick / virtualItems / candidates change.
  const subscribeEmpty = useCallback(() => () => {}, [])
  const scrollMetrics = useSyncExternalStore(subscribeEmpty, () => scrollTick)
  void scrollMetrics

  const offscreenCards = useMemo(() => {
    void scrollTick
    const root = scrollRef.current
    if (!root || candidates.length === 0) {
      return []
    }
    const viewportRect = root.getBoundingClientRect()
    const unanchoredRects = new Map<string, { top: number; bottom: number }>()
    for (const candidate of candidates) {
      if (candidate.slotIndex === null) {
        const element = root.querySelector<HTMLElement>(
          `[data-decision-card-unanchored-uid="${CSS.escape(candidate.itemUid)}"]`
        )
        if (element) {
          const rect = element.getBoundingClientRect()
          unanchoredRects.set(candidate.itemUid, { top: rect.top, bottom: rect.bottom })
        }
      }
    }
    return computeOffscreenDecisionCards(candidates, {
      scrollTop: root.scrollTop,
      clientHeight: root.clientHeight,
      virtualItems,
      unanchoredRects,
      viewportRect: { top: viewportRect.top, bottom: viewportRect.bottom }
    })
  }, [candidates, scrollRef, scrollTick, virtualItems])

  const effectiveIndex =
    offscreenCards.length === 0
      ? 0
      : cursorIndex === null || cursorIndex >= offscreenCards.length
        ? offscreenCards.length - 1
        : cursorIndex

  const handleStep = useCallback(
    (delta: -1 | 1) => {
      if (offscreenCards.length <= 1) {
        return
      }
      const nextIndex = cycleStickyDockIndex(effectiveIndex, delta, offscreenCards.length)
      setCursorIndex(nextIndex)
      const target = offscreenCards[nextIndex]
      if (target) {
        onJumpToDecisionCard({ itemUid: target.itemUid, questionId: target.questionId })
      }
    },
    [effectiveIndex, offscreenCards, onJumpToDecisionCard]
  )

  const handleJump = useCallback(
    (card: OffscreenDecisionCard) => {
      onJumpToDecisionCard({ itemUid: card.itemUid, questionId: card.questionId })
    },
    [onJumpToDecisionCard]
  )

  if (offscreenCards.length === 0) {
    return null
  }

  const bar = (
    <StickyDockBar
      offscreenCards={offscreenCards}
      cursorIndex={effectiveIndex}
      onStep={handleStep}
      onJump={handleJump}
    />
  )

  if (!inline && traySlot.hosted) {
    return traySlot.slot ? createPortal(bar, traySlot.slot) : null
  }

  return (
    <div className="shrink-0 px-3 pb-2 sm:px-4">
      <div className="mx-auto w-full max-w-(--chat-content-max-width) overflow-hidden rounded-lg border border-border bg-muted/40">
        {bar}
      </div>
    </div>
  )
}
