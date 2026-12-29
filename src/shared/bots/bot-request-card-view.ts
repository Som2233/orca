// What a bot-request card shows, from the card and Orca's reading of it: its heading, its line, its
// avatar dot and whether it opens the answer. Each platform draws it and passes its translations.
import type { AgentMessageSource } from '../agent-session/journal/agent-session-message-source'
import type { BotCardSay } from '../native-chat/bot-cards/bot-card-copy'
import type { BotRequestCard, BotRequestCardReading } from './bot-request-card'

export const BOT_REQUEST_CARD_COPY = {
  notSentTo: 'Not sent to',
  asked: 'Asked',
  handedTo: 'Handed to',
  paused: '{{bot}} is paused.',
  botsOff: 'Bots are off.',
  depthCapExceeded:
    'Delegation depth limit reached; only the primary bot can delegate across bots.',
  primaryDelegationPolicy: 'Start a new chat or follow up in a chat delegated by the primary bot.',
  chatNotOwnedByDelegator: "Target chat wasn't delegated by the primary bot.",
  invalidDelegationType: "Message type isn't allowed for this cross-bot delegation.",
  chatNotFound: "Target chat wasn't found on {{bot}}.",
  botNotFound: "{{bot}} wasn't found.",
  invalidRequestType: 'Unsupported request type for {{bot}}.',
  workerNotAllowed: "Worker can't hand off this request.",
  sameChat: 'Already in this chat.',
  surfaceLockConflict: "{{bot}}'s resource is busy with another active task.",
  mandateExceeded: 'Request exceeds the allowed permission level.',
  maxReassignmentsReached: 'Too many reassignments; needs manual review.',
  multipleExclusiveResources: 'Task targets multiple exclusive resources and must be split.',
  couldNotTake: "{{bot}} couldn't take it."
} as const

export type BotRequestCardCopyId = keyof typeof BOT_REQUEST_CARD_COPY
export type BotRequestCardSay = BotCardSay<BotRequestCardCopyId>

export function sentRequestHeading(purpose: BotRequestCard['purpose']): 'asked' | 'handedTo' {
  return purpose === 'question' ? 'asked' : 'handedTo'
}

export type BotRequestCardDot = 'done' | 'interrupted' | 'permission' | 'working'

export type BotRequestCardView = {
  heading: string
  /** The subject when sent, else why Orca didn't send it. */
  line: string
  /** Sent: the bot's name opens the chat it went to. */
  sent: boolean
  dot: BotRequestCardDot | null
  /** On the row's mark: failed when not sent, running while the asked bot works. */
  badge: 'running' | 'failed' | null
  /** The answer, which the card opens to show. */
  answer: string | null
  copyText: string
}

// Why Orca didn't send it, for the owner, by refusal code; the bot reads its own sentence.
const REFUSAL_COPY: Record<string, BotRequestCardCopyId> = {
  bot_paused: 'paused',
  bots_disabled: 'botsOff',
  depth_cap_exceeded: 'depthCapExceeded',
  primary_delegation_policy: 'primaryDelegationPolicy',
  chat_not_owned_by_delegator: 'chatNotOwnedByDelegator',
  invalid_delegation_type: 'invalidDelegationType',
  bot_chat_not_found: 'chatNotFound',
  bot_not_found: 'botNotFound',
  bot_request_type: 'invalidRequestType',
  bot_request_worker: 'workerNotAllowed',
  bot_self: 'sameChat',
  surface_lock_conflict: 'surfaceLockConflict',
  l1_anchor_mandate_exceeded: 'mandateExceeded',
  max_reassignments_reached: 'maxReassignmentsReached',
  multiple_exclusive_resources: 'multipleExclusiveResources'
}

export function botRequestRefusalCopyKey(refusal: string | undefined): BotRequestCardCopyId {
  return refusal && Object.hasOwn(REFUSAL_COPY, refusal) ? REFUSAL_COPY[refusal]! : 'couldNotTake'
}

/** Strips a single trailing full stop (ASCII or CJK) for compact one-line row summaries. */
export function formatInlineBotRequestReason(line: string): string {
  return line.replace(/[.。]$/, '')
}

/** The avatar's dot for a sent request; none for a handoff it kept or a request not sent. */
function requestDot(
  card: BotRequestCard,
  outcome: BotRequestCardReading['outcome'],
  activity: string
): BotRequestCardDot | null {
  if (!card.messageId) {
    return null
  }
  if (outcome === 'answered' || outcome === 'posted') {
    return 'done'
  }
  // A handoff it read and ended its turn on is still its job; only a question goes unanswered.
  if (outcome === 'unanswered' && card.purpose === 'handoff') {
    return null
  }
  if (outcome === 'unanswered' || outcome === 'dropped') {
    return 'interrupted'
  }
  return activity === 'permission' ? 'permission' : 'working'
}

export function botRequestCardView(
  card: BotRequestCard,
  reading: Pick<BotRequestCardReading, 'outcome' | 'answer'>,
  /** The asked bot's workspace activity, for the working or permission dot. */
  activity: string,
  say: BotRequestCardSay
): BotRequestCardView {
  const sent = Boolean(card.messageId)
  const heading = say(sent ? sentRequestHeading(card.purpose) : 'notSentTo')
  const line = sent
    ? card.subject
    : say(botRequestRefusalCopyKey(card.refusal), { bot: card.toBotName })
  const answer = reading.answer || null
  const dot = requestDot(card, reading.outcome, activity)
  return {
    heading,
    line,
    sent,
    dot,
    badge: !sent ? 'failed' : dot === 'working' ? 'running' : null,
    answer,
    copyText: [card.subject, answer].filter(Boolean).join('\n\n')
  }
}

const NO_MAIL: readonly string[] = []

/** The mail a "Message from" notice points at, which a request card may already show. */
export function mailNoticeMessageIds(from: AgentMessageSource | undefined): readonly string[] {
  return from?.orchestration?.message === 'mail-notice'
    ? from.orchestration.messages.map((message) => message.messageId)
    : NO_MAIL
}
