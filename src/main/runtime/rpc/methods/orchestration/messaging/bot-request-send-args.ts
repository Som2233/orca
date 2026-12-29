// What a bot request's admission is given: the mail, who sends it and for whom, and where it lands.
import type { z } from 'zod'
import { parseBotAddress } from '../../../../../../shared/bot-roster'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { normalizePrimaryBotId } from '../../../../../../shared/bots/bot-primary'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  prepareCrossBotDispatchSurface,
  resolveTurnSenderPrincipal,
  type PreparedCrossBotDispatchSurface
} from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import { containsExternalQuotedFence } from '../../../../../bots/external-taint-lease-stamp'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose,
  type BotRequestPurpose
} from '../../../../../bots/requests/bot-request-policy'
import { assertOwnGroupSeat } from './bot-group-request-chat'
import { refuse, type ActingMail, type ActingSender, type ReceivingBot } from './bot-recipient'
import { ownerChatCard } from './bot-request-owner-card'
import { askedInConversation } from './bot-request-record'
import { exposeMessage } from './mailbox-message-receipt'
import type { SendParams } from './send-params'
import { botChatMailReachNow } from '../../bots-chats'
import {
  enforceRuntimeCrossBotDepthOne,
  readRuntimePrimaryBotId,
  shouldBlockPrimaryHomeChatFallback
} from '../../../../orchestration/db/dispatch-depth'

/** `--chat new`: the receiving bot starts a new chat for a handoff or question. */
export const BOT_NEW_CHAT = 'new'

/** `--chat new` goes with `--to bot:<name>` and a handoff or question, so no other mail (status
 *  included: it brings no job) opens a chat. */
export function assertNewChatAddress(
  to: string,
  type: string | undefined,
  primaryPolicyActive = false
): void {
  if (parseBotAddress(to) === null || !isBotRequestPurpose(type) || type === 'status') {
    throw new OrchestrationError(
      'invalid_argument',
      primaryPolicyActive
        ? '--chat new starts a new chat on a bot, yours included, so send it with --to bot:<name> and --type question (or --type handoff on your own bot).'
        : '--chat new starts a new chat on a bot, yours included, so send it with --to bot:<name> and --type handoff or --type question.'
    )
  }
}

/** Enforces cross-bot Depth-1 ahead of `statusNoteInstead` and `--chat new` validation for `--type status`. */
export async function enforcePreStatusCrossBotDepthOne(input: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  acting: ActingSender
  receiving: ReceivingBot
  mail: { to: string; newChat?: boolean; params: SendParamsInput }
}): Promise<void> {
  const { runtime, db, acting, receiving, mail } = input
  const target = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
  if (
    target &&
    runtime.bots.enabled() &&
    acting.bot &&
    acting.bot.id !== target.id &&
    mail.params.type === 'status'
  ) {
    const asked = askedInConversation(runtime, acting)
    const card = ownerChatCard(acting, receiving, mail.params, asked)
    try {
      await enforceRuntimeCrossBotDepthOne({
        runtime,
        db,
        acting,
        target,
        type: 'status',
        receiving,
        inGroup: isBotGroupMemberSession(acting.sessionId)
      })
    } catch (error) {
      card.refused(error)
      throw error
    }
  }
  if (mail.newChat) {
    assertNewChatAddress(
      mail.to,
      mail.params.type,
      normalizePrimaryBotId(readRuntimePrimaryBotId(runtime)) !== null
    )
  }
}

export type SendParamsInput = Pick<
  z.infer<typeof SendParams>,
  'subject' | 'body' | 'type' | 'priority' | 'threadId' | 'item'
>

export type SendBotRequestArgs = ActingMail & {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  params: SendParamsInput
  from: string
  to: string
  receiving: ReceivingBot
  acting: ActingSender
  senderRunId: string | undefined
  senderPaneKey: string | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  messageId?: string
  /** Who sent it as the card shows them, for a sender this Orca has no record of (another computer's). */
  senderSnapshot?: string
  /** Store images claimed for the receiving chat (`send --item --file`). */
  images?: readonly string[]
  /** Nudges the sender runs later instead of now. */
  held?: (() => void)[]
  /** Commits with the request's admission, before anyone is woken for it. */
  onAdmitted?: () => void
  /** Orca picked the addressed chat (`--item`'s, a maker comment's); the sender didn't name it. */
  chatPicked?: boolean
  /** Fall back to Home Chat at admission if the addressed chat is confirmed closed. */
  homeOnceClosed?: true
}

export function blockedBotRequestReceipt(
  db: OrchestrationDb,
  targetName: string,
  blocked: Exclude<BotRequestAdmission, { kind: 'sent' }>
): { sent: false; receipt: unknown } {
  const earlier = db.getMessageById(blocked.messageId)
  return {
    sent: false,
    receipt: {
      ...(earlier ? { message: exposeMessage(earlier) } : {}),
      duplicate: true,
      next: `${targetName} already has this request, so no second message was sent.`
    }
  }
}

export async function prepareBotRequestDispatchSurface(input: {
  db: OrchestrationDb
  askId: string
  dispatchId: string | undefined
  acting: {
    bot: Pick<Bot, 'id'> | null
    turn: Pick<ActingSender['turn'], 'askedBy' | 'originPlace' | 'wokenAt' | 'origin'>
  }
  targetBotId: string
  body: string | undefined
}): Promise<PreparedCrossBotDispatchSurface | null> {
  if (input.acting.bot?.id === input.targetBotId) {
    return null
  }
  return prepareCrossBotDispatchSurface({
    db: input.db,
    askId: input.askId,
    dispatchId: input.dispatchId ?? null,
    targetBotId: input.targetBotId,
    senderPrincipal: resolveTurnSenderPrincipal(input.acting.turn.askedBy, input.acting.bot?.id),
    anchorKey: input.acting.turn.originPlace?.url ?? input.acting.turn.wokenAt?.placeId ?? null,
    body: input.body ?? '',
    taintedExternal:
      input.acting.turn.wokenAt !== null ||
      input.acting.turn.origin !== undefined ||
      containsExternalQuotedFence(input.body)
  })
}

export function assertBotRequestTargetAdmissible(
  args: Pick<SendBotRequestArgs, 'runtime' | 'params' | 'receiving' | 'acting'>,
  inGroup: boolean,
  landsInOtherChat: boolean
): { bot: Bot; purpose: BotRequestPurpose } {
  const { runtime, params, receiving, acting } = args
  assertOwnGroupSeat(runtime, acting.worker ? null : acting.sessionId, receiving)
  const bot = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
  const refusal = bot
    ? botRequestRefusal({
        enabled: runtime.bots.enabled(),
        target: bot,
        senderBotId: acting.bot?.id ?? null,
        toOtherChat: landsInOtherChat,
        type: params.type,
        fromWorker: acting.worker !== undefined,
        inGroup
      })
    : botNotFound(receiving.bot.name, runtime.bots.list())
  if (refusal || !bot || !isBotRequestPurpose(params.type)) {
    return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
  }
  return { bot, purpose: params.type }
}

export function isQuestionLinkedHandoff(
  db: OrchestrationDb,
  record: {
    fromBotId: string | null
    toBotId: string
    purpose: string
    answersRequest?: string
  }
): boolean {
  return (
    record.fromBotId !== null &&
    record.fromBotId === record.toBotId &&
    record.purpose === 'handoff' &&
    record.answersRequest !== undefined &&
    db.getBotRequest(record.answersRequest)?.purpose === 'question'
  )
}

export function shouldFallbackClosedChatToHome(
  args: Pick<SendBotRequestArgs, 'runtime' | 'acting' | 'receiving' | 'homeOnceClosed'>,
  target: Bot,
  inGroup: boolean
): boolean {
  return (
    args.homeOnceClosed === true &&
    args.receiving.chat !== null &&
    !shouldBlockPrimaryHomeChatFallback({
      runtime: args.runtime,
      senderBot: args.acting.bot,
      targetBotId: target.id,
      inGroup
    }) &&
    botChatMailReachNow(args.runtime, target, args.receiving.chat).kind === 'closed'
  )
}

export async function runWithDispatchSurfaceCleanup<T>(
  db: OrchestrationDb,
  messageId: string,
  surface: PreparedCrossBotDispatchSurface | null,
  runDelivery: () => Promise<T>
): Promise<T> {
  try {
    const receipt = await runDelivery()
    if (!db.getMessageById(messageId)) {
      await surface?.abortStaging()
    }
    return receipt
  } catch (error) {
    surface?.releaseUncommittedLease()
    await surface?.abortStaging()
    throw error
  }
}
