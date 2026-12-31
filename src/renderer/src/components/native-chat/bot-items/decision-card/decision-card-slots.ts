import type { Bot } from '../../../../../../shared/bot-types'
import { isBotPrimary } from '../../../../../../shared/bots/bot-primary'
import type { BotItem } from '../../../../../../shared/bots/bot-items'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { resolveDecisionCardChatTarget } from '@/components/bots/items/decision-card-chat-target'
import {
  securityApprovalCardSummary,
  type SecurityApprovalCardItem,
  type SecurityApprovalKindLabels
} from './security-approval-client'
import type { StickyDockCandidate } from './decision-sticky-dock-model'

export type AnchoredDecisionIndex = {
  /** Exact `${uid}\u0000${questionId}` keys for structured ask notes in loaded slots. */
  byQuestion: ReadonlySet<string>
  /** Item UIDs anchored by legacy ask notes that carry no `questionId`. */
  legacyUids: ReadonlySet<string>
  /** Every item UID present in any `needsYou` slot. */
  anyUids: ReadonlySet<string>
}

export function anchoredDecisionKey(uid: string, questionId: string): string {
  return `${uid}\u0000${questionId}`
}

/** Finds the transcript slot index containing a decision card, preferring exact `questionId` match
 *  and falling back to a matching `itemUid` only when the target or slot entry lacks a `questionId`. */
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
    if (
      slot?.kind === 'message' &&
      slot.needsYou?.some((entry) => entry.uid === itemUid && (!questionId || !entry.questionId))
    ) {
      return i
    }
  }
  return -1
}

/** Collects both exact `(uid, questionId)` anchors and legacy questionless anchors from `slots`. */
export function collectAnchoredDecisions(
  slots: readonly NativeChatTranscriptSlot[]
): AnchoredDecisionIndex {
  const byQuestion = new Set<string>()
  const legacyUids = new Set<string>()
  const anyUids = new Set<string>()
  for (const slot of slots) {
    if (slot.kind !== 'message' || !slot.needsYou) {
      continue
    }
    for (const entry of slot.needsYou) {
      anyUids.add(entry.uid)
      if (entry.questionId) {
        byQuestion.add(anchoredDecisionKey(entry.uid, entry.questionId))
      } else {
        legacyUids.add(entry.uid)
      }
    }
  }
  return { byQuestion, legacyUids, anyUids }
}

/** Collects item UIDs currently anchored by a `needsYou` slot in the loaded transcript. */
export function collectAnchoredDecisionUids(
  slots: readonly NativeChatTranscriptSlot[]
): Set<string> {
  return new Set(collectAnchoredDecisions(slots).anyUids)
}

/** Whether `item`'s currently active question has a matching anchor in `anchors`. */
export function isDecisionItemAnchored(
  anchors: AnchoredDecisionIndex,
  item: Pick<BotItem, 'uid' | 'waitingAsk' | 'question'>
): boolean {
  const activeQuestionId = item.waitingAsk ?? item.question?.eventId ?? null
  if (activeQuestionId) {
    return (
      anchors.byQuestion.has(anchoredDecisionKey(item.uid, activeQuestionId)) ||
      anchors.legacyUids.has(item.uid)
    )
  }
  return anchors.anyUids.has(item.uid)
}

/** Returns active `needs_you` items routed to `sessionId` whose active question has no Journal anchor. */
export function filterUnanchoredNeedsYouItems({
  items,
  bot,
  sessionId,
  anchors,
  anchoredUids,
  hasMoreHistory
}: {
  items: readonly BotItem[]
  bot: Pick<Bot, 'chatSessionId'>
  sessionId: string
  anchors?: AnchoredDecisionIndex
  anchoredUids?: ReadonlySet<string>
  hasMoreHistory: boolean
}): BotItem[] {
  return items.filter((item) => {
    if (item.status !== 'needs_you') {
      return false
    }
    if (anchors ? isDecisionItemAnchored(anchors, item) : anchoredUids?.has(item.uid) === true) {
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

/** Pending chat-originated security approval requests scoped to `sessionId` (Scheme A). */
export function filterSessionSecurityApprovals(
  approvals: readonly SecurityApprovalCardItem[],
  sessionId: string | null
): SecurityApprovalCardItem[] {
  if (!sessionId) {
    return []
  }
  return approvals.filter((item) => item.status === 'pending' && item.originSessionId === sessionId)
}

/** Pending chatless security approval proposals (`originSessionId === null`) for desktop approval views. */
export function filterChatlessSecurityApprovals(
  approvals: readonly SecurityApprovalCardItem[]
): SecurityApprovalCardItem[] {
  return approvals.filter((item) => item.status === 'pending' && item.originSessionId === null)
}

/** True when `sessionId` is the primary bot's Home Chat, where chatless CLI proposals surface. */
export function isPrimaryBotHomeChat(
  bot:
    | {
        readonly id: string
        readonly hostId?: string
        readonly chatSessionId?: string | null
        readonly harnessRole?: Bot['harnessRole']
      }
    | null
    | undefined,
  sessionId: string | null,
  primaryBotId: string | null | undefined
): boolean {
  if (!bot || !sessionId || bot.chatSessionId !== sessionId) {
    return false
  }
  return isBotPrimary(primaryBotId, bot) || bot.harnessRole === 'primary-router'
}

/** Combines session-scoped approvals with chatless proposals when viewing the primary Home Chat. */
export function filterVisibleSessionSecurityApprovals(
  approvals: readonly SecurityApprovalCardItem[],
  sessionId: string | null,
  includeChatless = false
): SecurityApprovalCardItem[] {
  const sessionMatched = filterSessionSecurityApprovals(approvals, sessionId)
  if (!includeChatless) {
    return sessionMatched
  }
  const seen = new Set(sessionMatched.map((item) => item.approvalId))
  const chatless = filterChatlessSecurityApprovals(approvals).filter(
    (item) => !seen.has(item.approvalId)
  )
  return [...sessionMatched, ...chatless]
}

/** Projects a pending security approval into a sticky-dock candidate for NativeChatDecisionStickyDock. */
export function toSecurityApprovalStickyCandidate(
  item: SecurityApprovalCardItem,
  kindLabels?: Partial<SecurityApprovalKindLabels>
): StickyDockCandidate {
  return {
    itemUid: item.approvalId,
    questionId: item.approvalId,
    summary: securityApprovalCardSummary(item, kindLabels),
    slotIndex: null,
    lastActivityAt: item.createdAt
  }
}

/** Projects a pending or intercepted outbox send intent into a sticky-dock candidate. */
export function toOutboxStickyCandidate(item: {
  intentId: string
  targetChannelAnchor: string
  previewBody: string
  createdAt: number
}): StickyDockCandidate {
  return {
    itemUid: item.intentId,
    questionId: item.intentId,
    summary: `${item.targetChannelAnchor} · ${item.previewBody.slice(0, 60)}`,
    slotIndex: null,
    lastActivityAt: item.createdAt
  }
}
