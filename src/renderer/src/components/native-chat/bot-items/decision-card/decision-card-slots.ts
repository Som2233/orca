import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem } from '../../../../../../shared/bots/bot-items'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { resolveDecisionCardChatTarget } from '@/components/bots/items/decision-card-chat-target'

/** Finds the transcript slot index containing a decision card, preferring exact questionId match
 *  and falling back to the latest slot matching `itemUid` for legacy asks without a questionId. */
export function nativeChatDecisionCardSlotIndexOf(
  slots: readonly NativeChatTranscriptSlot[],
  itemUid: string,
  questionId?: string | null
): number {
  if (questionId) {
    for (let i = slots.length - 1; i >= 0; i -= 1) {
      const slot = slots[i]
      if (
        slot?.kind === 'message' &&
        slot.needsYou?.some((entry) => entry.uid === itemUid && entry.questionId === questionId)
      ) {
        return i
      }
    }
  }
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const slot = slots[i]
    if (slot?.kind === 'message' && slot.needsYou?.some((entry) => entry.uid === itemUid)) {
      return i
    }
  }
  return -1
}

/** Collects item UIDs currently anchored by a `needsYou` slot in the loaded transcript. */
export function collectAnchoredDecisionUids(
  slots: readonly NativeChatTranscriptSlot[]
): Set<string> {
  const uids = new Set<string>()
  for (const slot of slots) {
    if (slot.kind !== 'message' || !slot.needsYou) {
      continue
    }
    for (const entry of slot.needsYou) {
      uids.add(entry.uid)
    }
  }
  return uids
}

/** Returns active `needs_you` items routed to `sessionId` that have no Journal anchor in `slots`. */
export function filterUnanchoredNeedsYouItems({
  items,
  bot,
  sessionId,
  anchoredUids,
  hasMoreHistory
}: {
  items: readonly BotItem[]
  bot: Pick<Bot, 'chatSessionId'>
  sessionId: string
  anchoredUids: ReadonlySet<string>
  hasMoreHistory: boolean
}): BotItem[] {
  return items.filter((item) => {
    if (item.status !== 'needs_you') {
      return false
    }
    if (anchoredUids.has(item.uid)) {
      return false
    }
    const target = resolveDecisionCardChatTarget(bot, item)
    if (target.sessionId !== sessionId) {
      return false
    }
    // Deleted-chat fallback cards never existed in Home Chat's journal; render them immediately.
    if (target.fallbackReason === 'closed_chat') {
      return true
    }
    // Wait until older pages are exhausted before assuming a normal/automation item lacks a journal anchor.
    return !hasMoreHistory
  })
}
