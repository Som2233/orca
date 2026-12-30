import { resolveDecisionCardChatTarget } from '@/components/bots/items/decision-card-chat-target'
import type { InboxOutboxItemView } from '@/components/activity/inbox/harness-inbox-client'
import type { Bot } from '../../../../../../shared/bot-types'
import { botItemQuestionLine } from '../../../../../../shared/bots/bot-item-ask'
import type { BotItem } from '../../../../../../shared/bots/bot-items'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { getLiveItem, liveItemKey } from '../bot-item-live-cache'
import { isBotAskedItemWaiting } from '../bot-item-live-read'
import {
  filterVisibleSessionSecurityApprovals,
  toOutboxStickyCandidate,
  toSecurityApprovalStickyCandidate
} from './decision-card-slots'
import type { StickyDockCandidate } from './decision-sticky-dock-model'
import type {
  SecurityApprovalCardItem,
  SecurityApprovalKindLabels
} from './security-approval-client'
import { isDecisionCardSubmittingByUid } from './use-decision-card-draft'

export function collectStickyDockCandidates(args: {
  bot: Bot | null
  sessionId: string | null
  slots: readonly NativeChatTranscriptSlot[]
  needsYouItems: readonly BotItem[]
  sessionSecurityApprovals: readonly SecurityApprovalCardItem[]
  sessionOutboxItems: readonly InboxOutboxItemView[]
  securityKindLabels: SecurityApprovalKindLabels
}): StickyDockCandidate[] {
  const {
    bot,
    sessionId,
    slots,
    needsYouItems,
    sessionSecurityApprovals,
    sessionOutboxItems,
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

  // Strictly session-scoped: chatless background proposals live ONLY in Inbox and never interrupt chat.
  for (const approval of filterVisibleSessionSecurityApprovals(
    sessionSecurityApprovals,
    sessionId,
    false
  )) {
    if (!byUid.has(approval.approvalId)) {
      byUid.set(
        approval.approvalId,
        toSecurityApprovalStickyCandidate(approval, securityKindLabels)
      )
    }
  }
  for (const outbox of sessionOutboxItems) {
    if (!byUid.has(outbox.intentId)) {
      byUid.set(outbox.intentId, toOutboxStickyCandidate(outbox))
    }
  }
  return [...byUid.values()]
}
