import {
  botItemCommentImages,
  parseBotItemEventId,
  type BotItem,
  type BotItemCommentImage,
  type BotItemEvent,
  type BotItemStatus
} from '../../../../../../shared/bots/bot-items'
import {
  botItemQuestionLine,
  botItemQuestionShape,
  type BotItemDecision
} from '../../../../../../shared/bots/bot-item-ask'
import {
  botItemHostWaitingAsk,
  botItemQuestionPairing
} from '../../../../../../shared/bots/bot-item-question-answers'
import { botItemAnswer } from '../../../../../../shared/bots/bot-item-answer-lines'
import type { NativeChatBotAskedItem } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { isBotAskedItemWaiting } from '../bot-item-live-read'

export {
  collectAnchoredDecisions,
  collectAnchoredDecisionUids,
  filterUnanchoredNeedsYouItems,
  isDecisionItemAnchored,
  nativeChatDecisionCardSlotIndexOf,
  type AnchoredDecisionIndex
} from './decision-card-slots'

export type DecisionCardStatus =
  | 'active'
  | 'submitting'
  | 'answered'
  | 'superseded'
  | 'closed_unanswered'

export type DecisionCardAnswerSummary =
  | { kind: 'selected'; answer: string }
  | { kind: 'custom'; answer: string }
  | {
      kind: 'multi'
      count: number
      skipped: number
      details: readonly { question: string; answer: string | null }[]
    }

export type DecisionCardSourceBadge = 'automation' | 'closed_chat' | null

export type DecisionCardViewState = {
  status: DecisionCardStatus
  questionId: string | null
  bodyMarkdown: string
  decisions: readonly BotItemDecision[]
  images: readonly BotItemCommentImage[]
  answerSummary: DecisionCardAnswerSummary | null
  answeredAt: number | null
  answeredByQuestion: readonly (string | null)[]
  latestQuestionId: string | null
  sourceBadge: DecisionCardSourceBadge
  sourceTitle: string | null
  itemNumber: number | null
  itemTitle: string
  itemStatus: BotItemStatus | null
  closeNote: string | null
  askedAt: number | null
}

function findFreeformOwnerReply(
  events: readonly BotItemEvent[],
  askEventId: string | null
): BotItemEvent | null {
  const askIndex = askEventId ? events.findIndex((event) => event.id === askEventId) : -1
  const start = askIndex >= 0 ? askIndex + 1 : 0
  for (let i = start; i < events.length; i += 1) {
    const event = events[i]!
    if (event.kind === 'status' && event.data.to !== 'needs_you' && event.data.cause !== 'answer') {
      return null
    }
    if (event.kind === 'commented' && event.actor.kind !== 'owner') {
      return null
    }
    if (event.kind === 'commented' && event.actor.kind === 'owner') {
      if (event.data.plain === true) {
        continue
      }
      const text = typeof event.data.text === 'string' ? event.data.text.trim() : ''
      if (text) {
        return event
      }
    }
  }
  return null
}

function findAskEvent(
  asked: NativeChatBotAskedItem,
  liveItem: BotItem | null,
  events: readonly BotItemEvent[]
): BotItemEvent | null {
  if (asked.questionId) {
    return events.find((event) => event.id === asked.questionId) ?? null
  }
  if (liveItem?.question?.eventId) {
    const byLive = events.find((event) => event.id === liveItem.question?.eventId)
    if (byLive) {
      return byLive
    }
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!
    if (event.kind === 'commented' && event.actor.kind !== 'owner') {
      const shape = botItemQuestionShape(event.data)
      if (shape.decisions.length > 0) {
        return event
      }
    }
  }
  return null
}

function isNewerAskWaiting(asked: NativeChatBotAskedItem, liveItem: BotItem | null): string | null {
  if (!liveItem) {
    return null
  }
  const latest = botItemHostWaitingAsk(liveItem) ?? liveItem.question?.eventId ?? null
  if (!latest || !asked.questionId || latest === asked.questionId) {
    return null
  }
  const latestNum = parseBotItemEventId(latest)
  const askedNum = parseBotItemEventId(asked.questionId)
  if (latestNum !== null && askedNum !== null && latestNum > askedNum) {
    return latest
  }
  return null
}

/** Derives the 5-state view model of an inline decision card from live item + merged events. */
export function deriveDecisionCardState({
  asked,
  liveItem,
  events,
  submitting = false
}: {
  asked: NativeChatBotAskedItem
  liveItem: BotItem | null
  events: readonly BotItemEvent[]
  submitting?: boolean
}): DecisionCardViewState {
  const askEvent = findAskEvent(asked, liveItem, events)
  const questionId = asked.questionId ?? askEvent?.id ?? liveItem?.question?.eventId ?? null
  const pairing = liveItem && events.length > 0 ? botItemQuestionPairing(liveItem, events) : null
  const paired = questionId && pairing ? pairing.questions.get(questionId) : undefined

  const eventShape = askEvent ? botItemQuestionShape(askEvent.data) : null
  const liveQuestionMatches =
    liveItem?.question !== null &&
    liveItem?.question !== undefined &&
    (!asked.questionId || liveItem.question.eventId === asked.questionId)

  const decisions: readonly BotItemDecision[] =
    paired?.shape.decisions ??
    eventShape?.decisions ??
    (liveQuestionMatches ? (liveItem.question?.decisions ?? []) : [])

  let bodyMarkdown = ''
  if (eventShape) {
    bodyMarkdown = eventShape.body || (eventShape.decisions.length === 0 ? asked.question : '')
  } else if (liveQuestionMatches && liveItem.question) {
    bodyMarkdown =
      decisions.length > 0
        ? (liveItem.question.gist ?? '')
        : liveItem.question.text || asked.question
  } else {
    bodyMarkdown = asked.question
  }

  const images: readonly BotItemCommentImage[] = askEvent
    ? botItemCommentImages(askEvent.data)
    : liveQuestionMatches
      ? (liveItem.question?.images ?? [])
      : []

  const waiting = isBotAskedItemWaiting(asked, liveItem)
  const answeredByQuestion: (string | null)[] = decisions.map((_, index) => {
    const answerEvent = paired?.answers[index]
    if (!answerEvent || !paired) {
      return null
    }
    return botItemAnswer(paired.shape, index, answerEvent.data)?.words ?? null
  })

  let status: DecisionCardStatus
  let answerSummary: DecisionCardAnswerSummary | null = null
  let answeredAt: number | null = null
  let latestQuestionId: string | null = null

  if (waiting) {
    status = submitting ? 'submitting' : 'active'
  } else if (paired && paired.answers.some(Boolean)) {
    status = 'answered'
    const resolvedAnswers = paired.answers
      .map((answerEvent, index) => ({
        index,
        event: answerEvent,
        parsed: answerEvent ? botItemAnswer(paired.shape, index, answerEvent.data) : null
      }))
      .filter((entry) => entry.event !== null)
    answeredAt = resolvedAnswers.reduce<number | null>(
      (max, entry) => (entry.event ? Math.max(max ?? 0, entry.event.at) : max),
      null
    )
    if (paired.shape.decisions.length === 1) {
      const single = resolvedAnswers[0]?.parsed
      if (single) {
        answerSummary = single.picked
          ? { kind: 'selected', answer: single.words }
          : { kind: 'custom', answer: single.words }
      }
    } else {
      const count = resolvedAnswers.length
      const skipped = Math.max(0, paired.shape.decisions.length - count)
      answerSummary = {
        kind: 'multi',
        count,
        skipped,
        details: paired.shape.decisions.map((decision, index) => ({
          question: botItemQuestionLine(decision.question),
          answer: answeredByQuestion[index] ?? null
        }))
      }
    }
  } else {
    const newerAskId = isNewerAskWaiting(asked, liveItem)
    if (paired?.ended === 'replaced' || newerAskId !== null) {
      status = 'superseded'
      latestQuestionId = newerAskId ?? (liveItem ? botItemHostWaitingAsk(liveItem) : null)
    } else {
      const freeformReply =
        decisions.length === 0 ? findFreeformOwnerReply(events, questionId) : null
      if (freeformReply) {
        status = 'answered'
        answeredAt = freeformReply.at
        const replyText =
          typeof freeformReply.data.text === 'string' ? freeformReply.data.text.trim() : ''
        answerSummary = replyText ? { kind: 'custom', answer: replyText } : null
      } else {
        status = 'closed_unanswered'
      }
    }
  }

  const sourceBadge: DecisionCardSourceBadge =
    liveItem?.chat?.kind === 'automation'
      ? 'automation'
      : liveItem?.chat?.gone === true
        ? 'closed_chat'
        : null

  return {
    status,
    questionId,
    bodyMarkdown,
    decisions,
    images,
    answerSummary,
    answeredAt,
    answeredByQuestion,
    latestQuestionId,
    sourceBadge,
    sourceTitle: liveItem?.chat?.title ?? null,
    itemNumber: liveItem?.number ?? null,
    itemTitle: liveItem?.title ?? botItemQuestionLine(asked.question),
    itemStatus: liveItem?.status ?? null,
    closeNote: liveItem?.closeNote ?? null,
    askedAt: askEvent?.at ?? liveItem?.lastActivityAt ?? null
  }
}
