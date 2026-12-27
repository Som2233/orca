// Bots DB worker SQL for 1h / 24h note-only Waiting item check-backs (SRC-19).
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemRecord } from './bot-items-schema'
import {
  BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS,
  BOT_ITEM_WAITING_CHECK_BACK_FOLLOW_UP_MS,
  BOT_ITEM_WAITING_CHECK_BACK_WHY,
  BOT_ITEM_WAITING_CHECK_BACK_WHY_24H
} from './bot-item-waiting-check-back'

const USAGE_LIMIT_WHY = 'usage-limit'

type Candidate = {
  uid: string
  ownerBotId: string
  waitNote: string | null
  stage: '1h' | '24h'
}

function eligibleWaitingWhere(
  activeBotIds: readonly string[],
  skipUids: readonly string[],
  why: string
): { sql: string; args: string[] } {
  const skipClause =
    skipUids.length > 0 ? ' AND items.uid NOT IN (SELECT value FROM json_each(?))' : ''
  const sql = `
    FROM items
    JOIN item_events ev ON ev.id = items.wait_event
    WHERE items.status = 'waiting'
      AND items.wait_event IS NOT NULL
      AND items.assignee_kind IS NULL
      AND items.owner_bot_id IN (SELECT value FROM json_each(?))${skipClause}
      AND NOT (
        json_extract(ev.actor, '$.kind') = 'orca'
        AND json_extract(ev.actor, '$.why') = '${USAGE_LIMIT_WHY}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM item_events cb
        WHERE cb.item_uid = items.uid
          AND cb.id > items.wait_event
          AND cb.kind = 'commented'
          AND json_extract(cb.actor, '$.kind') = 'orca'
          AND json_extract(cb.actor, '$.why') = '${why}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM bot_pr_watches w
        WHERE w.item_uid = items.uid
          AND w.paused_reason IS NULL
      )`
  const args: string[] = [JSON.stringify(activeBotIds)]
  if (skipUids.length > 0) {
    args.push(JSON.stringify(skipUids))
  }
  return { sql, args }
}

/** Earliest timestamp when any eligible unchecked Waiting item will be due (1h or 24h), or null. */
export function readNextWaitingCheckBackAt(
  db: SyncDatabase,
  readOnly: boolean,
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): number | null {
  if (readOnly || activeBotIds.length === 0) {
    return null
  }
  const first = eligibleWaitingWhere(activeBotIds, skipUids, BOT_ITEM_WAITING_CHECK_BACK_WHY)
  const firstRow = db
    .prepare(
      `SELECT MIN(MAX(ev.created_at + ?, COALESCE(items.snoozed_until, 0))) AS next_at${first.sql}`
    )
    .get(BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS, ...first.args)
  const followUp = eligibleWaitingWhere(activeBotIds, skipUids, BOT_ITEM_WAITING_CHECK_BACK_WHY_24H)
  const followUpRow = db
    .prepare(
      `SELECT MIN(MAX(ev.created_at + ?, COALESCE(items.snoozed_until, 0))) AS next_at${followUp.sql}`
    )
    .get(BOT_ITEM_WAITING_CHECK_BACK_FOLLOW_UP_MS, ...followUp.args)
  const candidates = [firstRow?.next_at, followUpRow?.next_at].filter(
    (v): v is number => typeof v === 'number'
  )
  return candidates.length > 0 ? Math.min(...candidates) : null
}

function selectWaitingCheckBackCandidates(
  db: SyncDatabase,
  now: number,
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): Candidate[] {
  const firstCutoff = now - BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS
  const first = eligibleWaitingWhere(activeBotIds, skipUids, BOT_ITEM_WAITING_CHECK_BACK_WHY)
  const firstRows = db
    .prepare(
      `SELECT items.uid, items.owner_bot_id, ev.data AS wait_data${first.sql}
         AND (items.snoozed_until IS NULL OR items.snoozed_until <= ?)
         AND ev.created_at <= ?`
    )
    .all(...first.args, now, firstCutoff)
    .map((row) => ({
      uid: String(row.uid),
      ownerBotId: String(row.owner_bot_id),
      waitNote: waitNoteFromJson(row.wait_data),
      stage: '1h' as const
    }))
  const seen = new Set(firstRows.map((entry) => entry.uid))

  const followUpCutoff = now - BOT_ITEM_WAITING_CHECK_BACK_FOLLOW_UP_MS
  const followUp = eligibleWaitingWhere(activeBotIds, skipUids, BOT_ITEM_WAITING_CHECK_BACK_WHY_24H)
  const followUpRows = db
    .prepare(
      `SELECT items.uid, items.owner_bot_id, ev.data AS wait_data${followUp.sql}
         AND (items.snoozed_until IS NULL OR items.snoozed_until <= ?)
         AND ev.created_at <= ?`
    )
    .all(...followUp.args, now, followUpCutoff)
    .filter((row) => !seen.has(String(row.uid)))
    .map((row) => ({
      uid: String(row.uid),
      ownerBotId: String(row.owner_bot_id),
      waitNote: waitNoteFromJson(row.wait_data),
      stage: '24h' as const
    }))

  return [...firstRows, ...followUpRows]
}

/** Finds eligible note-only Waiting items and appends 1h / 24h check-back comments inside `transaction`. */
export function runWaitingCheckBacks(
  store: {
    db: SyncDatabase
    readOnly: boolean
    tx: <T>(write: () => T) => T
    add: (
      uid: string,
      actor: { kind: 'orca'; why: string },
      data: Record<string, unknown>,
      now: number
    ) => void
  },
  now: number,
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
  if (store.readOnly || activeBotIds.length === 0) {
    return []
  }
  // Read outside a write lock so a no-op call takes no BEGIN IMMEDIATE.
  if (selectWaitingCheckBackCandidates(store.db, now, activeBotIds, skipUids).length === 0) {
    return []
  }
  return store.tx(() => {
    const checked: Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] = []
    for (const { uid, ownerBotId, waitNote, stage } of selectWaitingCheckBackCandidates(
      store.db,
      now,
      activeBotIds,
      skipUids
    )) {
      const why =
        stage === '24h' ? BOT_ITEM_WAITING_CHECK_BACK_WHY_24H : BOT_ITEM_WAITING_CHECK_BACK_WHY
      const durationLabel = stage === '24h' ? '24 hours' : '1 hour'
      const text = waitNote
        ? `Waited ${durationLabel} on "${waitNote}" with nothing set to wake you.`
        : `Waited ${durationLabel} with nothing set to wake you.`
      store.add(uid, { kind: 'orca', why }, waitNote ? { text, note: waitNote } : { text }, now)
      checked.push({ uid, ownerBotId })
    }
    return checked
  })
}

function waitNoteFromJson(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'note' in parsed) {
      const note = parsed.note
      return typeof note === 'string' && note.trim() ? note.trim() : null
    }
  } catch {
    // Malformed event payload: fall back to the note-less check-back wording.
  }
  return null
}
