import { useCallback } from 'react'
import {
  triggerDecisionCardPulse,
  type BotDecisionCardTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type {
  HistoryJumpResult,
  NativeChatHistoryJumpTarget
} from '../../viewport/navigation/use-native-chat-history-jump'
import type { NativeChatNavigationRequest } from '../../viewport/navigation/use-native-chat-navigation-request'
import { nativeChatDecisionCardSlotIndexOf } from './decision-card-slots'

/** Resolves a decision-card history jump step in loaded slots, or requests an older page. */
export function nativeChatDecisionCardHistoryStep(
  slots: readonly NativeChatTranscriptSlot[],
  card: BotDecisionCardTarget,
  request: Pick<NativeChatNavigationRequest, 'issue' | 'nextRequestId'>,
  holdHistory: () => void,
  sessionId: string | null
): 'landed' | 'page' {
  const index = nativeChatDecisionCardSlotIndexOf(slots, card.itemUid, card.questionId)
  if (index >= 0) {
    const slot = slots[index]
    if (slot?.kind === 'message') {
      request.issue({
        kind: 'rail',
        messageId: slot.message.id,
        requestId: request.nextRequestId(),
        fromLink: true,
        decisionCard: { ...card, sessionId }
      })
      return 'landed'
    }
  }
  holdHistory()
  return 'page'
}

/** Scrolls directly to an unanchored fallback decision card and triggers its highlight pulse. */
export function useNativeChatDecisionCardJump(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  sessionId: string | null,
  beginNavigation: () => void,
  readerLeavesEnd: () => void,
  releaseHistory: () => void,
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
): {
  scrollToUnanchoredDecisionCard: (card: BotDecisionCardTarget) => boolean
  jumpToDecisionCard: (card: BotDecisionCardTarget) => void
  onDecisionCardLanded: (card: BotDecisionCardTarget) => void
} {
  const scrollToUnanchoredDecisionCard = useCallback(
    (card: BotDecisionCardTarget): boolean => {
      const root = scrollRef.current
      if (!root) {
        return false
      }
      const element = root.querySelector<HTMLElement>(
        `[data-decision-card-unanchored-uid="${CSS.escape(card.itemUid)}"]`
      )
      if (!element) {
        return false
      }
      readerLeavesEnd()
      const targetHeight = element.getBoundingClientRect().height
      const viewportHeight = root.clientHeight
      element.scrollIntoView({
        behavior: 'smooth',
        block: targetHeight > viewportHeight * 0.75 ? 'start' : 'center'
      })
      if (sessionId) {
        triggerDecisionCardPulse(sessionId, card)
      }
      return true
    },
    [readerLeavesEnd, scrollRef, sessionId]
  )

  const jumpToDecisionCard = useCallback(
    (card: BotDecisionCardTarget) => {
      beginNavigation()
      if (scrollToUnanchoredDecisionCard(card)) {
        return
      }
      readerLeavesEnd()
      startHistoryJump({ kind: 'decision-card', card }, (result) => {
        if (result !== 'landed' && result !== 'aborted' && result !== 'superseded') {
          releaseHistory()
          scrollToUnanchoredDecisionCard(card)
        }
      })
    },
    [
      beginNavigation,
      readerLeavesEnd,
      releaseHistory,
      scrollToUnanchoredDecisionCard,
      startHistoryJump
    ]
  )

  const onDecisionCardLanded = useCallback(
    (card: BotDecisionCardTarget) => {
      if (sessionId) {
        triggerDecisionCardPulse(sessionId, card)
      }
    },
    [sessionId]
  )

  return {
    scrollToUnanchoredDecisionCard,
    jumpToDecisionCard,
    onDecisionCardLanded
  }
}
