// Structured-session journal provenance & retired Home Chat verification for legacy delegated chats.
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { CONTINUED_IN_NEW_HOME_ROW_PREFIX } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { mailNoticeMessageIds } from '../../../../shared/bots/bot-request-card-view'
import { bearsBotHomeName } from '../../../bots/bot-home-chat-name'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import type { OrchestrationDb } from './orchestration-db'

export function readEarliestChatMessage(db: OrchestrationDb, handles: readonly string[]) {
  if (handles.length === 1) {
    return db.db
      .prepare(
        `SELECT br.message_id, br.from_bot_id, br.to_bot_id, br.purpose, br.record
           FROM messages m
           LEFT JOIN bot_requests br ON br.message_id = m.id
          WHERE m.to_handle = ?
          ORDER BY m.sequence ASC
          LIMIT 1`
      )
      .get(handles[0])
  }
  return db.db
    .prepare(
      `SELECT br.message_id, br.from_bot_id, br.to_bot_id, br.purpose, br.record
         FROM messages m
         LEFT JOIN bot_requests br ON br.message_id = m.id
        WHERE m.to_handle IN (?, ?)
        ORDER BY m.sequence ASC
        LIMIT 1`
    )
    .get(handles[0], handles[1])
}

export type StructuredDelegationRecord = {
  conversationName?: string
  conversationNameSource?: 'user'
}

export type StructuredDelegationJournalReads = Pick<JournalSqlReads, 'promptItem' | 'visitItems'>

export type StructuredDelegationHost = {
  journalReads?: (sessionId: string) => Promise<Partial<StructuredDelegationJournalReads>>
  deps?: {
    store?: {
      getConversation?: (sessionId: string) => StructuredDelegationRecord | null
    }
  }
}

export function isRetiredHomeStatusItem(itemId: string, body: AgentJournalItemBody): boolean {
  if (body.kind !== 'status') {
    return false
  }
  const identity = parseAgentJournalItemKey(itemId)
  const clientMessageId = identity?.provider === 'orca' ? identity.clientMessageId : ''
  return (
    clientMessageId.startsWith(CONTINUED_IN_NEW_HOME_ROW_PREFIX) ||
    itemId.startsWith(CONTINUED_IN_NEW_HOME_ROW_PREFIX) ||
    body.presentation === 'continued-in-new-home'
  )
}

export function hasRetiredHomeRecord(
  host: StructuredDelegationHost | null | undefined,
  sessionIds: readonly string[]
): boolean {
  const getConversation = host?.deps?.store?.getConversation
  if (typeof getConversation !== 'function') {
    return false
  }
  for (const sessionId of sessionIds) {
    const record = getConversation(sessionId)
    if (record && bearsBotHomeName(record)) {
      return true
    }
  }
  return false
}

async function scanJournalForRetiredHomeMarker(
  reads: Partial<StructuredDelegationJournalReads>
): Promise<{ ok: boolean; retiredHome: boolean }> {
  if (typeof reads.visitItems !== 'function') {
    return { ok: false, retiredHome: false }
  }
  const controller = new AbortController()
  let retiredHome = false
  try {
    await reads.visitItems(
      { kinds: ['status'], outputs: 'preview', signal: controller.signal },
      (itemId, _sequence, body) => {
        if (isRetiredHomeStatusItem(itemId, body)) {
          retiredHome = true
          controller.abort()
        }
      }
    )
    return { ok: true, retiredHome }
  } catch {
    return retiredHome ? { ok: true, retiredHome: true } : { ok: false, retiredHome: false }
  }
}

/**
 * Verifies a pre-patch delegated chat (`createdChat === undefined`) fail-closed against the
 * structured session host:
 * 1) The root chat's first prompt item must be a root user `mail-notice` naming `earliestMessageId`.
 * 2) Neither the session records (`bearsBotHomeName`) nor the journals
 *    (`CONTINUED_IN_NEW_HOME_ROW_PREFIX`) may mark the chat as a retired Home Chat.
 */
export async function verifyLegacyDelegatedChatJournal(input: {
  host: StructuredDelegationHost | null | undefined
  targetChatId: string
  targetRoot: string
  earliestMessageId: string
}): Promise<{ owned: boolean; isHomeChat: boolean }> {
  const { host, targetChatId, targetRoot, earliestMessageId } = input
  const getConversation = host?.deps?.store?.getConversation
  const journalReads = host?.journalReads
  if (typeof getConversation !== 'function' || typeof journalReads !== 'function') {
    return { owned: false, isHomeChat: false }
  }
  const sessionIds = [...new Set([targetRoot, targetChatId])]
  const records = sessionIds
    .map((id) => getConversation(id))
    .filter((record): record is StructuredDelegationRecord => record !== null)
  if (records.length === 0) {
    return { owned: false, isHomeChat: false }
  }
  if (records.some((record) => bearsBotHomeName(record))) {
    return { owned: false, isHomeChat: true }
  }

  let rootReads: Partial<StructuredDelegationJournalReads>
  try {
    rootReads = await journalReads(targetRoot)
  } catch {
    return { owned: false, isHomeChat: false }
  }
  if (typeof rootReads.promptItem !== 'function') {
    return { owned: false, isHomeChat: false }
  }
  let firstPrompt: Awaited<ReturnType<StructuredDelegationJournalReads['promptItem']>>
  try {
    firstPrompt = await rootReads.promptItem('first')
  } catch {
    return { owned: false, isHomeChat: false }
  }
  if (
    !firstPrompt ||
    firstPrompt.body.kind !== 'message' ||
    firstPrompt.body.role !== 'user' ||
    firstPrompt.body.from?.orchestration?.message !== 'mail-notice' ||
    !mailNoticeMessageIds(firstPrompt.body.from).includes(earliestMessageId)
  ) {
    return { owned: false, isHomeChat: false }
  }

  for (const sessionId of sessionIds) {
    let reads = rootReads
    if (sessionId !== targetRoot) {
      try {
        reads = await journalReads(sessionId)
      } catch {
        return { owned: false, isHomeChat: false }
      }
    }
    const scan = await scanJournalForRetiredHomeMarker(reads)
    if (!scan.ok) {
      return { owned: false, isHomeChat: false }
    }
    if (scan.retiredHome) {
      return { owned: false, isHomeChat: true }
    }
  }

  return { owned: true, isHomeChat: false }
}
