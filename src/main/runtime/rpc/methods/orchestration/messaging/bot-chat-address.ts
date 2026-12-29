// `--to bot:<name> --chat <id>`: mail to one of a bot's chats, which then routes as that chat's
// session address does; `--chat new` starts a new chat for it.
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import { normalizePrimaryBotId } from '../../../../../../shared/bots/bot-primary'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../../../shared/shell/launch/shell-argument-quoting'
import {
  terminalWorkerStartCommand,
  terminalWorkerTargetOfRef
} from '../../../../../../shared/bots/bot-item-terminal-ref'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { botNotFound } from '../../../../../bots/requests/bot-request-policy'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { Bot } from '../../../../../../shared/bot-types'
import { resolveItem } from '../../bots-items-write-support'
import { botChatMailReach, botChatTakingMail } from '../../bots-chats'
import { readRuntimePrimaryBotId } from '../../../../orchestration/db/dispatch-depth'
import { mayReachBot, readActingSender, refuse } from './bot-recipient'
import { askedInConversation } from './bot-request-record'
import { writePreSendBotRefusalCard } from './bot-request-owner-card'
import { assertNewChatAddress, BOT_NEW_CHAT } from './bot-request-send-args'
import { sendToBot } from './bot-request-send'

export { assertNewChatAddress, BOT_NEW_CHAT }
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { assertNoStatusFiles, recordedStatusSender } from './bot-status-note'
import { itemMailFilesBody, withItemMailFiles } from './bot-item-mail-files'

async function recordPreSendBotRefusalCard(
  context: Parameters<typeof sendToBot>[0],
  input: {
    to: string
    params: { type?: string; subject: string }
    sender: Parameters<typeof sendToBot>[1]['sender']
    from: string
    pairedSender?: Parameters<typeof sendToBot>[1]['pairedSender']
    pairedDevice?: boolean
    carriedAskers?: Parameters<typeof sendToBot>[1]['carriedAskers']
    teammate?: Parameters<typeof sendToBot>[1]['teammate']
  },
  callerSessionId: string | undefined,
  error: unknown
): Promise<void> {
  if (
    !(error instanceof OrchestrationError) ||
    (error.code !== 'bot_chat_not_found' && error.code !== 'bot_not_found')
  ) {
    return
  }
  const name = parseBotAddress(input.to)
  if (name === null) {
    return
  }
  const { runtime } = context
  const db = runtime.getOrchestrationDb()
  const acting = await readActingSender(runtime, db, callerSessionId, input, null).catch(() => null)
  if (!acting) {
    return
  }
  const target = botOfAddress(runtime.bots.list(), name)
  const targetRef = target ? { id: target.id, name: target.name } : { id: `unknown:${name}`, name }
  writePreSendBotRefusalCard(
    acting,
    targetRef,
    input.params,
    askedInConversation(runtime, acting),
    error
  )
}

/** `--chat` and bot addresses, ahead of ordinary routing: the address mail goes on to, or the
 *  receipt when a bot took it. */
export async function routeBotMail(
  context: Parameters<typeof sendToBot>[0],
  input: Omit<Parameters<typeof sendToBot>[1], 'newChat' | 'chatPicked'> & {
    params: { chat?: string; item?: string; files?: string[] }
    /** From a paired Orca: files it uploaded to this Orca's store for the item's chat. */
    attachments?: readonly string[]
  }
): Promise<{ to: string; body?: string } | { receipt: unknown }> {
  const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const statusSender = await recordedStatusSender(
    context.runtime,
    input,
    input.sender,
    callerSessionId
  )
  assertNoStatusFiles(statusSender, input.params.files)
  const normalizedParams =
    input.params.chat !== undefined
      ? { ...input.params, chat: input.params.chat.trim() }
      : input.params
  const primaryPolicyActive =
    normalizePrimaryBotId(readRuntimePrimaryBotId(context.runtime)) !== null

  const normalizedInput = { ...input, params: normalizedParams }
  let mail: typeof normalizedInput = normalizedInput
  let newChat = false
  let to: string
  let reachesBot = false
  try {
    const rawChat = await chatForItem(context.runtime, input.to, normalizedParams, statusSender)
    const chat = input.homeOnceClosed
      ? await chatUnlessClosed(context.runtime, input.to, rawChat)
      : rawChat
    mail = await withItemMailFiles(context.runtime, normalizedInput, chat)
    newChat = chat === BOT_NEW_CHAT
    to = mail.to
    if (newChat) {
      if (parseBotAddress(to) === null) {
        assertNewChatAddress(to, mail.params.type, primaryPolicyActive)
      }
    } else if (chat !== undefined) {
      to = await botChatAddress(context.runtime, to, chat)
    }
    // Checked first so other mail keeps sending without a pause before it is stored.
    reachesBot = mayReachBot(context.runtime, to, mail.sender)
  } catch (error) {
    await recordPreSendBotRefusalCard(context, input, callerSessionId, error)
    throw error
  }
  const toBot =
    reachesBot &&
    (await sendToBot(context, {
      ...mail,
      to,
      newChat,
      chatPicked: mail.params.item !== undefined,
      pairedDevice: !!context.pairedDeviceId
    }))
  if (toBot) {
    return { receipt: toBot.receipt }
  }
  // Ordinary mail takes no image blocks: its admitted files all go in its body.
  return mail.images === input.images ? { to } : { to, body: itemMailFilesBody(mail) }
}

/** Drops a named chat to Home Chat only when that chat is confirmed closed, never on transient
 *  unverifiable lineage or missing records. */
async function chatUnlessClosed(
  runtime: OrcaRuntimeService,
  to: string,
  chat: string | undefined
): Promise<string | undefined> {
  if (chat === undefined) {
    return undefined
  }
  const trimmed = chat.trim()
  if (!trimmed || trimmed === BOT_NEW_CHAT) {
    return trimmed
  }
  const name = parseBotAddress(to)
  const bot = name === null ? undefined : botOfAddress(runtime.bots.list(), name)
  if (!bot) {
    return trimmed
  }
  const id = trimmed.startsWith('chat:') ? trimmed.slice('chat:'.length) : trimmed
  const sessionId = parseOrcaSessionAddress(id) ?? (isOrcaSessionId(id) ? id : null)
  if (!sessionId) {
    return trimmed
  }
  return (await botChatMailReach(runtime, bot, sessionId)).kind === 'closed' ? undefined : trimmed
}

/** `--item <n>` names the chat that owns item n while it takes mail, else the Home Chat, as the
 *  item's own change mail goes. */
async function chatForItem(
  runtime: OrcaRuntimeService,
  to: string,
  { chat, item }: { chat?: string; item?: string },
  /** A recorded status may name its sender's own item: it lands on that item, not in a chat. */
  statusSender: Bot | null = null
): Promise<string | undefined> {
  if (item === undefined) {
    return chat
  }
  if (chat !== undefined) {
    throw new OrchestrationError(
      'invalid_argument',
      'Pass --item or --chat, not both. Nothing was sent.'
    )
  }
  const bot = addressedBot(runtime, to, '--item', item)
  const record = await resolveItem(runtime.botItems.store(), item)
  if (record.ownerBotId === statusSender?.id) {
    return undefined
  }
  if (record.ownerBotId !== bot.id) {
    throw new OrchestrationError(
      'invalid_argument',
      `Item ${record.number} is not ${bot.name}'s, so pick one that \`orca bot item list --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists.`
    )
  }
  return (await botChatTakingMail(runtime, bot, record.chatId)) ? record.chatId : undefined
}

function addressedBot(runtime: OrcaRuntimeService, to: string, flag: string, item?: string): Bot {
  const name = parseBotAddress(to)
  if (name === null) {
    const terminal = flag === '--item' ? terminalWorkerTargetOfRef(to) : null
    if (terminal !== null) {
      const itemRef = item?.trim() || '<n>'
      throw new OrchestrationError(
        'invalid_argument',
        `--item names one of a bot's items, so send it with --to bot:<name>. To hand the task to that running agent, run \`${terminalWorkerStartCommand(terminal, itemRef)}\`.`
      )
    }
    throw new OrchestrationError(
      'invalid_argument',
      `${flag} names one of a bot's ${flag === '--chat' ? 'chats' : 'items'}, so send it with --to bot:<name>.`
    )
  }
  const bots = runtime.bots.list()
  return botOfAddress(bots, name) ?? refuse(botNotFound(name, bots))
}

/** `--to bot:<name> --chat <id>`: the address of that chat, refused unless it is one of that bot's. */
export async function botChatAddress(
  runtime: OrcaRuntimeService,
  to: string,
  rawChat: string
): Promise<OrcaSessionAddress> {
  const bot = addressedBot(runtime, to, '--chat')
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const chat = rawChat.trim()
  // `orca bot chats` prints `chat:<id>`; the bare id and a session address name it too.
  const id = chat.startsWith('chat:') ? chat.slice('chat:'.length) : chat
  const sessionId = parseOrcaSessionAddress(id) ?? (isOrcaSessionId(id) ? id : null)
  if (!sessionId || botOfSession(runtime.bots, sessionId)?.id !== bot.id) {
    return refuse({
      code: 'bot_chat_not_found',
      message: `${bot.name} has no chat ${chat || rawChat}, so pick one that \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists.`
    })
  }
  return formatOrcaSessionAddress(sessionId)
}
