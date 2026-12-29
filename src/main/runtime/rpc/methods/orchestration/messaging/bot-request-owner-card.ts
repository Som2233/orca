// The card a request to a bot leaves in the chat that sent it: Orca's line of what was sent and to whom,
// or why it wasn't, never the bot's. Connector conversations' turns, workers' requests, group rooms
// and accepted status notes get none; policy or routing refusals still leave a "Not sent to" card.
import { writeInChat } from '../../../../../bots/bot-chat-status-line'
import {
  answeredOnCard,
  type BotRequestRecord
} from '../../../../../bots/requests/bot-request-view'
import {
  botRequestCardBody,
  type BotRequestCard
} from '../../../../../../shared/bots/bot-request-card'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { toOtherChat, type ActingSender, type ReceivingBot } from './bot-recipient'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'

function cardPurposeForWrite(
  type: string | undefined,
  fields: Pick<BotRequestCard, 'messageId' | 'refusal'>
): BotRequestCard['purpose'] | null {
  if (type === 'question' || type === 'handoff') {
    return type
  }
  // Refused sends (including rejected --type status or invalid types) still show a "Not sent to" card.
  return fields.refusal !== undefined && fields.messageId === undefined ? 'question' : null
}

function ownerCardSessionId(
  acting: ActingSender,
  asked: Pick<BotRequestRecord, 'askedInConversation'>
): string | null {
  // A worker's request is the worker's: its answer comes back to the worker, not the chat.
  return !acting.worker &&
    acting.sessionId &&
    !acting.sessionId.startsWith('bot-group-member-') &&
    answeredOnCard(asked)
    ? acting.sessionId
    : null
}

export function ownerChatCard(
  acting: ActingSender,
  receiving: ReceivingBot,
  params: { type?: string; subject: string },
  asked: Pick<BotRequestRecord, 'askedInConversation'>
): {
  write: (fields: Pick<BotRequestCard, 'messageId' | 'refusal'>) => void
  refused: (error: unknown) => void
} {
  const target = receiving.bot
  const eligibleSessionId = ownerCardSessionId(acting, asked)
  const sessionId =
    eligibleSessionId && (target.id !== acting.bot?.id || toOtherChat(receiving, eligibleSessionId))
      ? eligibleSessionId
      : null
  const write = (fields: Pick<BotRequestCard, 'messageId' | 'refusal'>): void => {
    const purpose = cardPurposeForWrite(params.type, fields)
    if (!sessionId || !purpose) {
      return
    }
    const card: BotRequestCard = {
      toBotId: target.id,
      toBotName: target.name,
      purpose,
      subject: sliceAtCodeUnitLimit(params.subject, 300),
      ...fields
    }
    writeInChat(sessionId, botRequestCardBody(card), 'bot-request')
  }
  return {
    write,
    refused: (error) => {
      if (error instanceof OrchestrationError) {
        write({ refusal: error.code })
      }
    }
  }
}

/** Leaves a "Not sent to" card when routing refused before `sendToBot` (e.g. unknown bot or chat). */
export function writePreSendBotRefusalCard(
  acting: ActingSender,
  target: { id: string; name: string },
  params: { type?: string; subject: string },
  asked: Pick<BotRequestRecord, 'askedInConversation'>,
  error: OrchestrationError
): void {
  const sessionId = ownerCardSessionId(acting, asked)
  const purpose = cardPurposeForWrite(params.type, { refusal: error.code })
  if (!sessionId || !purpose) {
    return
  }
  const card: BotRequestCard = {
    toBotId: sliceAtCodeUnitLimit(target.id, 200) || 'unknown',
    toBotName: sliceAtCodeUnitLimit(target.name, 200) || 'Bot',
    purpose,
    subject: sliceAtCodeUnitLimit(params.subject, 300),
    refusal: sliceAtCodeUnitLimit(error.code, 80)
  }
  writeInChat(sessionId, botRequestCardBody(card), 'bot-request')
}
