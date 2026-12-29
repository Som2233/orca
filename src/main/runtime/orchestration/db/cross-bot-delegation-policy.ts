// Orca-layer Depth-1 enforcement and authoritative ownership proof for primary bot cross-bot follow-ups.
import type { Bot } from '../../../../shared/bot-types'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import { soleTeammateOfActsFor, type BotRequestAsker } from '../../../../shared/bots/bot-acts-for'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { botHomeOfActsFor, botHomeRoots } from '../../../../shared/bots/bot-home-of'
import { isBotPrimary, normalizePrimaryBotId } from '../../../../shared/bots/bot-primary'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { canonicalOrcaSessionId } from '../addressing/session-lineage/canonical-orca-session-id'
import { OrchestrationError } from '../orchestration-error'
import {
  hasRetiredHomeRecord,
  readEarliestChatMessage,
  verifyLegacyDelegatedChatJournal,
  type StructuredDelegationHost
} from './cross-bot-delegation-journal-proof'
import type { OrchestrationDb } from './orchestration-db'

export const ORCA_CROSS_BOT_DEPTH_CAP = 1

export const CROSS_BOT_DELEGATION_REFUSAL_CODES = [
  'depth_cap_exceeded',
  'primary_delegation_policy',
  'chat_not_owned_by_delegator',
  'invalid_delegation_type'
] as const

export type CrossBotDelegationRefusalCode = (typeof CROSS_BOT_DELEGATION_REFUSAL_CODES)[number]

export type CrossBotDelegationCheckInput = {
  primaryBotId: string | null | undefined
  senderBot: { readonly id: string; readonly hostId?: string } | null | undefined
  targetBotId: string
  type?: string
  newChat?: boolean
  /** Resolved target session id when an existing chat was explicitly addressed (`--chat <id>` or session address). */
  targetChatId?: string | null
  /** True only when authoritative host records prove `targetChatId` was delegated by `senderBot`. */
  ownedByPrimaryDelegator?: boolean
  /** True when `targetChatId` resolves to any Home Chat of the target bot. */
  targetIsHomeChat?: boolean
  inGroup?: boolean
  fromWorker?: boolean
}

export type PrimaryDelegatedChatOwnership = {
  owned: boolean
  isHomeChat: boolean
}

function defaultChatRootOf(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Verifies via persisted host records (`bot_requests`, `messages`, `bot_conversation_acts_for`, and
 * target Home pointers) that `targetChatId` is a non-Home, non-automation, non-teammate delegated
 * chat originally initiated by `senderBot` on `targetBot`. Fails closed on missing or ambiguous proof.
 */
export async function isPrimaryDelegatedBotChat(input: {
  db: OrchestrationDb
  senderBot: Pick<Bot, 'id' | 'shares'>
  senderAskers?: readonly BotRequestAsker[]
  targetBot: Pick<Bot, 'id' | 'chatSessionId' | 'shares'>
  targetChatId: string
  rootOf?: (sessionId: string) => string
  host?: StructuredDelegationHost | null
}): Promise<PrimaryDelegatedChatOwnership> {
  const { db, senderBot, targetBot, targetChatId } = input
  const rootOf = input.rootOf ?? defaultChatRootOf
  if (!targetChatId || isBotGroupMemberSession(targetChatId)) {
    return { owned: false, isHomeChat: false }
  }
  const targetRoot = rootOf(targetChatId)
  const homeRoots = botHomeRoots(targetBot, rootOf)
  const matchesOwnerHome =
    targetBot.chatSessionId !== null &&
    (targetBot.chatSessionId === targetChatId || rootOf(targetBot.chatSessionId) === targetRoot)
  if (homeRoots.has(targetRoot) || matchesOwnerHome) {
    return { owned: false, isHomeChat: true }
  }

  // Enforce bot-share collaborator isolation on both sender and target chats.
  const senderAskers = input.senderAskers ?? []
  if (
    soleTeammateOfActsFor(senderAskers) !== null ||
    botHomeOfActsFor(senderBot, senderAskers) !== 'owner'
  ) {
    return { owned: false, isHomeChat: false }
  }
  const targetActsFor =
    db.getBotConversationActsFor(targetRoot) ??
    (targetChatId !== targetRoot ? db.getBotConversationActsFor(targetChatId) : undefined)
  if (
    targetActsFor?.automationId ||
    targetActsFor?.listHolder ||
    (targetActsFor &&
      (soleTeammateOfActsFor(targetActsFor.actsFor) !== null ||
        botHomeOfActsFor(targetBot, targetActsFor.actsFor) !== 'owner'))
  ) {
    return { owned: false, isHomeChat: false }
  }

  const handles = [...new Set([targetChatId, targetRoot])].map(
    (id) => `${ORCA_SESSION_ADDRESS_PREFIX}${id}`
  )
  const earliest = readEarliestChatMessage(db, handles)
  if (
    !earliest ||
    typeof earliest.message_id !== 'string' ||
    earliest.from_bot_id !== senderBot.id ||
    earliest.to_bot_id !== targetBot.id ||
    earliest.purpose !== 'question' ||
    typeof earliest.record !== 'string'
  ) {
    return { owned: false, isHomeChat: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(earliest.record)
  } catch {
    return { owned: false, isHomeChat: false }
  }
  if (!isPlainObject(parsed)) {
    return { owned: false, isHomeChat: false }
  }
  if (
    parsed.fromBotId !== senderBot.id ||
    parsed.toBotId !== targetBot.id ||
    parsed.fromWorker === true ||
    parsed.group !== undefined ||
    parsed.fromPairedComputer !== undefined ||
    parsed.fromPairedServer !== undefined ||
    parsed.fromComputer !== undefined
  ) {
    return { owned: false, isHomeChat: false }
  }

  const host = input.host !== undefined ? input.host : getStructuredAgentSessionHost()
  if (parsed.createdChat === true) {
    if (hasRetiredHomeRecord(host, [targetRoot, targetChatId])) {
      return { owned: false, isHomeChat: true }
    }
    return { owned: true, isHomeChat: false }
  }
  if (parsed.createdChat !== undefined) {
    return { owned: false, isHomeChat: false }
  }

  return verifyLegacyDelegatedChatJournal({
    host,
    targetChatId,
    targetRoot,
    earliestMessageId: earliest.message_id
  })
}

/**
 * Enforces Orca-layer Depth-1 when a primary bot is designated:
 * - Only the primary bot may delegate across bots (non-primary bots / workers throw `depth_cap_exceeded`).
 * - Primary bot new cross-bot delegation (`--chat new`) requires `--type question`.
 * - Primary bot follow-up to an existing chat (`--chat <id>`) allows `--type question` or `--type handoff`,
 *   strictly when authoritative persisted records prove the primary bot delegated that target chat
 *   (and never a Home Chat, automation chat, teammate share chat, or another bot's chat).
 * Native engine internal subagents and Antigravity Swarm remain unaffected.
 */
export function assertCrossBotDepthOne(input: CrossBotDelegationCheckInput): void {
  if (normalizePrimaryBotId(input.primaryBotId) === null) {
    return
  }
  if (input.inGroup || !input.senderBot) {
    return
  }
  if (input.fromWorker) {
    throw new OrchestrationError(
      'depth_cap_exceeded',
      'Only the designated primary bot may delegate to another bot (Orca Depth-1).'
    )
  }
  if (input.senderBot.id === input.targetBotId) {
    return
  }
  if (!isBotPrimary(input.primaryBotId, input.senderBot)) {
    throw new OrchestrationError(
      'depth_cap_exceeded',
      'Only the designated primary bot may delegate to another bot (Orca Depth-1).'
    )
  }
  if (input.type !== 'question' && input.type !== 'handoff') {
    throw new OrchestrationError(
      'invalid_delegation_type',
      'Primary bot cross-bot delegation only allows --type question (with --chat new or --chat <id>) or --type handoff (with --chat <id> for a delegated chat you started).'
    )
  }
  if (input.newChat === true) {
    if (input.type !== 'question') {
      throw new OrchestrationError(
        'invalid_delegation_type',
        'Primary bot cross-bot delegation with --chat new requires --type question.'
      )
    }
    return
  }
  if (input.targetChatId) {
    if (input.targetIsHomeChat === true) {
      throw new OrchestrationError(
        'chat_not_owned_by_delegator',
        "Primary bot cross-bot delegation cannot target another bot's Home Chat; use --chat new (with --type question) or --chat <id> for a delegated chat you started."
      )
    }
    if (input.ownedByPrimaryDelegator !== true) {
      throw new OrchestrationError(
        'chat_not_owned_by_delegator',
        'Primary bot can only follow up in an existing delegated chat it started on the target bot; use --chat new (with --type question) or specify a delegated chat ID you started.'
      )
    }
    return
  }
  throw new OrchestrationError(
    'primary_delegation_policy',
    'Primary bot cross-bot delegation requires --chat new (with --type question) or --chat <id> targeting a delegated chat you started (with --type question or --type handoff).'
  )
}

export function readRuntimePrimaryBotId(runtime: {
  getUIState?: () => { primaryBotId?: string | null }
}): string | null {
  if (typeof runtime.getUIState !== 'function') {
    return null
  }
  try {
    return runtime.getUIState().primaryBotId ?? null
  } catch {
    return null
  }
}

/** True when a closed-chat send must not silently fall back to the target bot's Home Chat. */
export function shouldBlockPrimaryHomeChatFallback(input: {
  runtime: { getUIState?: () => { primaryBotId?: string | null } }
  senderBot: Pick<Bot, 'id' | 'hostId'> | null | undefined
  targetBotId: string
  inGroup: boolean
}): boolean {
  const primaryBotId = readRuntimePrimaryBotId(input.runtime)
  return (
    normalizePrimaryBotId(primaryBotId) !== null &&
    !input.inGroup &&
    input.senderBot !== null &&
    input.senderBot !== undefined &&
    input.senderBot.id !== input.targetBotId &&
    isBotPrimary(primaryBotId, input.senderBot)
  )
}

export async function enforceRuntimeCrossBotDepthOne(input: {
  runtime: {
    getUIState?: () => { primaryBotId?: string | null }
    ensureStructuredAgentSessionHost?: () => Promise<unknown>
  }
  db: OrchestrationDb
  acting: {
    bot?: Pick<Bot, 'id' | 'hostId' | 'shares'> | null
    worker?: unknown
    turn?: { readonly askers: readonly BotRequestAsker[] }
  }
  target: Pick<Bot, 'id' | 'chatSessionId' | 'shares'>
  type: string
  receiving: { via: 'alias' | 'address'; chat: string | null; newChat?: boolean }
  inGroup: boolean
}): Promise<void> {
  const { runtime, db, acting, target, type, receiving, inGroup } = input
  const primaryBotId = readRuntimePrimaryBotId(runtime)
  const targetChatId = receiving.via === 'address' ? receiving.chat : null
  const needsOwnershipLookup =
    normalizePrimaryBotId(primaryBotId) !== null &&
    !inGroup &&
    acting.worker === undefined &&
    acting.bot !== null &&
    acting.bot !== undefined &&
    acting.bot.id !== target.id &&
    isBotPrimary(primaryBotId, acting.bot) &&
    receiving.newChat !== true &&
    Boolean(targetChatId) &&
    (type === 'question' || type === 'handoff')

  let ownership: PrimaryDelegatedChatOwnership = { owned: false, isHomeChat: false }
  if (needsOwnershipLookup && acting.bot && targetChatId) {
    if (
      !getStructuredAgentSessionHost() &&
      typeof runtime.ensureStructuredAgentSessionHost === 'function'
    ) {
      await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    }
    ownership = await isPrimaryDelegatedBotChat({
      db,
      senderBot: acting.bot,
      senderAskers: acting.turn?.askers,
      targetBot: target,
      targetChatId,
      host: getStructuredAgentSessionHost()
    })
  }

  assertCrossBotDepthOne({
    primaryBotId,
    senderBot: acting.bot,
    targetBotId: target.id,
    type,
    newChat: receiving.newChat === true,
    targetChatId,
    ownedByPrimaryDelegator: ownership.owned,
    targetIsHomeChat: ownership.isHomeChat,
    inGroup,
    fromWorker: acting.worker !== undefined
  })
}
