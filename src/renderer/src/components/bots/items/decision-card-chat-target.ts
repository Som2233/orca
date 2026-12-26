import { openBotHomeTab } from '@/lib/bot-catalog'
import { targetBotDecisionCard } from '@/lib/agent-session/open/bot-link-item-target'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { markSeen, openBotChatTab } from '../bot-session-open'

export type DecisionCardFallbackReason = 'automation' | 'closed_chat' | null

export type DecisionCardChatTarget = {
  sessionId: string | null
  isHome: boolean
  fallbackReason: DecisionCardFallbackReason
}

/** Resolves the conversation where a decision card lives: its originating chat, or the bot's Home Chat
 *  when triggered by an automation or when the original chat is gone. */
export function resolveDecisionCardChatTarget(
  bot: Pick<Bot, 'chatSessionId'>,
  item: Pick<BotItem, 'chat'>
): DecisionCardChatTarget {
  const homeSessionId = bot.chatSessionId ?? null
  if (item.chat.kind === 'automation') {
    return {
      sessionId: homeSessionId,
      isHome: true,
      fallbackReason: 'automation'
    }
  }
  if (item.chat.gone === true || !item.chat.id) {
    return {
      sessionId: homeSessionId,
      isHome: true,
      fallbackReason: item.chat.gone === true ? 'closed_chat' : null
    }
  }
  const isHome =
    item.chat.kind === 'home' || (homeSessionId !== null && item.chat.id === homeSessionId)
  return {
    sessionId: item.chat.id,
    isHome,
    fallbackReason: null
  }
}

/** Unified cross-session jump from any sidebar prompt row to the inline decision card in chat. */
export async function jumpToBotDecisionCard(
  bot: Bot,
  item: Pick<BotItem, 'uid' | 'chat' | 'question' | 'waitingAsk'>
): Promise<boolean> {
  const target = resolveDecisionCardChatTarget(bot, item)
  const decisionCard = {
    itemUid: item.uid,
    questionId: item.waitingAsk ?? item.question?.eventId ?? null
  }
  if (target.sessionId) {
    targetBotDecisionCard(target.sessionId, decisionCard)
  }
  if (target.isHome || !target.sessionId) {
    return openBotHomeTab(bot)
  }
  const opened = await openBotChatTab(bot, target.sessionId)
  if (opened) {
    void markSeen(bot, [target.sessionId])
    return true
  }
  // Original sub-chat could not open (deleted/archived): fall back to Home Chat with the same card target.
  if (bot.chatSessionId) {
    targetBotDecisionCard(bot.chatSessionId, decisionCard)
  }
  return openBotHomeTab(bot)
}
