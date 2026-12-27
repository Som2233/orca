import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotNeedsYouItems } from '@/components/activity/inbox/use-bot-needs-you-items'
import { resolveDecisionCardChatTarget } from '@/components/bots/items/decision-card-chat-target'
import type { BotDecisionCardTarget } from '@/lib/agent-session/open/bot-link-item-target'
import type { Bot } from '../../../../../../shared/bot-types'
import { botItemQuestionLine } from '../../../../../../shared/bots/bot-item-ask'
import type { BotItem } from '../../../../../../shared/bots/bot-items'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatComposerDecisionDockSlot } from '../../composer/tray/NativeChatComposerTrayStack'
import { getLiveItem, liveItemKey, subscribeLiveReadCache } from '../bot-item-live-cache'
import { isBotAskedItemWaiting } from '../bot-item-live-read'
import {
  isDecisionCardSubmittingByUid,
  subscribeAllDecisionCardDrafts
} from './use-decision-card-draft'

import {
  computeOffscreenDecisionCards,
  cycleStickyDockIndex,
  sameOffscreenCards,
  type OffscreenDecisionCard,
  type StickyDockCandidate
} from './decision-sticky-dock-model'
import {
  filterVisibleSessionSecurityApprovals,
  isPrimaryBotHomeChat,
  toSecurityApprovalStickyCandidate
} from './decision-card-slots'
import {
  useSecurityApprovalKindLabels,
  useSessionSecurityApprovals,
  type SecurityApprovalCardItem,
  type SecurityApprovalKindLabels
} from './security-approval-client'

export {
  computeOffscreenDecisionCards,
  cycleStickyDockIndex,
  type OffscreenDecisionCard,
  type StickyDockCandidate,
  type StickyDockViewportSample
} from './decision-sticky-dock-model'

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
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={scrollLabel}
          onClick={() => onJump(active)}
        >
          <span className="font-medium text-agent-question-text @max-[380px]/composer-tray-stack:hidden">
            {scrollLabel}
          </span>
          <span
            aria-hidden
            className="hidden font-medium text-agent-question-text @max-[380px]/composer-tray-stack:inline"
          >
            {active.direction === 'down' ? '↓' : '↑'}
          </span>
        </Button>
      </div>
    </div>
  )
}

function collectStickyDockCandidates(args: {
  bot: Bot | null
  sessionId: string | null
  slots: readonly NativeChatTranscriptSlot[]
  needsYouItems: readonly BotItem[]
  sessionSecurityApprovals: readonly SecurityApprovalCardItem[]
  includeChatless: boolean
  securityKindLabels: SecurityApprovalKindLabels
}): StickyDockCandidate[] {
  const {
    bot,
    sessionId,
    slots,
    needsYouItems,
    sessionSecurityApprovals,
    includeChatless,
    securityKindLabels
  } = args
  if (!sessionId) {
    return []
  }
  const byUid = new Map<string, StickyDockCandidate>()
  if (bot) {
    const needsYouItemsByUid = new Map(needsYouItems.map((item) => [item.uid, item] as const))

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
        if (!live || !isBotAskedItemWaiting(asked, live)) {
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

    for (const item of needsYouItems) {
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
  }

  for (const approval of filterVisibleSessionSecurityApprovals(
    sessionSecurityApprovals,
    sessionId,
    includeChatless
  )) {
    if (!byUid.has(approval.approvalId)) {
      byUid.set(
        approval.approvalId,
        toSecurityApprovalStickyCandidate(approval, securityKindLabels)
      )
    }
  }

  return [...byUid.values()]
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
  const primaryBotId = useAppStoreKey('primaryBotId')
  const includeChatless = isPrimaryBotHomeChat(bot, sessionId, primaryBotId)
  const { approvals: sessionSecurityApprovals } = useSessionSecurityApprovals(sessionId, {
    includeChatless
  })
  const securityKindLabels = useSecurityApprovalKindLabels()
  const liveVersion = useLiveReadVersion()
  const [offscreenCards, setOffscreenCards] = useState<OffscreenDecisionCard[]>([])
  const [cursorIndex, setCursorIndex] = useState<number | null>(null)

  // Collect all active pending decision cards in this conversation (slotted + unanchored/unloaded).
  const candidates = useMemo<StickyDockCandidate[]>(
    () =>
      recomputeOn([liveVersion], () =>
        collectStickyDockCandidates({
          bot,
          sessionId,
          slots,
          needsYouItems: needsYou.read?.items ?? [],
          sessionSecurityApprovals,
          includeChatless,
          securityKindLabels
        })
      ),
    [
      bot,
      includeChatless,
      liveVersion,
      needsYou.read?.items,
      securityKindLabels,
      sessionId,
      sessionSecurityApprovals,
      slots
    ]
  )

  // Compute offscreen decision cards from scroll geometry inside an effect (never during render).
  useLayoutEffect(() => {
    const root = scrollRef.current
    if (!sessionId || !root || candidates.length === 0) {
      setOffscreenCards((prev) => (prev.length === 0 ? prev : []))
      return
    }
    const update = (): void => {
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
      const next = computeOffscreenDecisionCards(candidates, {
        scrollTop: root.scrollTop,
        clientHeight: root.clientHeight,
        virtualItems,
        unanchoredRects,
        viewportRect: { top: viewportRect.top, bottom: viewportRect.bottom }
      })
      setOffscreenCards((prev) => (sameOffscreenCards(prev, next) ? prev : next))
    }
    update()
    root.addEventListener('scroll', update, { passive: true })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update)
      observer.observe(root)
    }
    return () => {
      root.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [bot, candidates, scrollRef, sessionId, virtualItems])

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
