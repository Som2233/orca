import { useEffect, useLayoutEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotLinkItemTarget,
  consumeBotLinkItem,
  type BotDecisionCardTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import { useNativeChatDecisionCardJump } from '../../bot-items/decision-card/use-native-chat-decision-card-jump'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

/** Opens the message or decision card a bot link names once this chat is shown and read: its row, or the live end
 *  when the link names none. */
export function useNativeChatBotLinkJump({
  isVisible,
  ready,
  sessionId,
  scrollRef,
  startHistoryJump,
  beginNavigation,
  readerLeavesEnd,
  cancelRailJump,
  releaseHistory,
  scrollToBottom
}: {
  isVisible: boolean
  ready: boolean
  sessionId: string | null
  scrollRef: React.RefObject<HTMLDivElement | null>
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  beginNavigation: () => void
  readerLeavesEnd: () => void
  cancelRailJump: () => void
  releaseHistory: () => void
  scrollToBottom: () => void
}): {
  jumpToDecisionCard: (card: BotDecisionCardTarget) => void
  onDecisionCardLanded: (card: BotDecisionCardTarget) => void
  decisionCardHost: {
    sessionId: string | null
    scrollRef: React.RefObject<HTMLDivElement | null>
    jumpToDecisionCard: (card: BotDecisionCardTarget) => void
  }
} {
  const { scrollToUnanchoredDecisionCard, jumpToDecisionCard, onDecisionCardLanded } =
    useNativeChatDecisionCardJump(
      scrollRef,
      sessionId,
      beginNavigation,
      readerLeavesEnd,
      releaseHistory,
      startHistoryJump
    )
  const linkTarget = useBotLinkItemTarget((state) =>
    isVisible && ready && state.target?.sessionId === sessionId ? state.target : null
  )
  // Drop a prior fold before the landing effect sees rows that drew with this link.
  useLayoutEffect(() => {
    if (linkTarget) {
      cancelRailJump()
    }
  }, [cancelRailJump, linkTarget])
  useEffect(() => {
    if (linkTarget) {
      beginNavigation()
      if (linkTarget.decisionCard) {
        const card = linkTarget.decisionCard
        if (scrollToUnanchoredDecisionCard(card)) {
          consumeBotLinkItem(linkTarget)
          return
        }
        startHistoryJump({ kind: 'decision-card', card }, (result) => {
          if (useBotLinkItemTarget.getState().target !== linkTarget) {
            return
          }
          consumeBotLinkItem(linkTarget)
          if (result === 'landed' || result === 'aborted' || result === 'superseded') {
            return
          }
          releaseHistory()
          if (scrollToUnanchoredDecisionCard(card)) {
            return
          }
          scrollToBottom()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        })
        return
      }
      const itemId = linkTarget.itemId
      if (itemId === undefined) {
        consumeBotLinkItem(linkTarget)
        scrollToBottom()
        return
      }
      startHistoryJump({ kind: 'item', id: itemId }, (result) => {
        if (useBotLinkItemTarget.getState().target !== linkTarget) {
          return
        }
        consumeBotLinkItem(linkTarget)
        if (result === 'missing' || result === 'failed' || result === 'budget-exhausted') {
          releaseHistory()
          scrollToBottom()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        }
      })
    }
  }, [
    linkTarget,
    startHistoryJump,
    scrollToUnanchoredDecisionCard,
    beginNavigation,
    releaseHistory,
    scrollToBottom
  ])
  return {
    jumpToDecisionCard,
    onDecisionCardLanded,
    decisionCardHost: { sessionId, scrollRef, jumpToDecisionCard }
  }
}
