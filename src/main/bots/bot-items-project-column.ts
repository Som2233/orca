import type { SqliteRow } from '../sqlite/sqlite-statement'
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemAddInput } from './bot-items-input'
import type { BotItemRecord } from './bot-items-schema'

// Explicit project attribution on a bot item; NULL falls back to owning bot or linked dispatch.
// Added at open time (never a write-floor step) so older builds continue writing the DB safely.
const ITEMS_PROJECT_ID_COLUMN_SQL = 'ALTER TABLE items ADD COLUMN project_id TEXT'
const ITEMS_PROJECT_ID_INDEX_SQL =
  'CREATE INDEX IF NOT EXISTS idx_items_project_id ON items(project_id) WHERE project_id IS NOT NULL'

const projectIdColumnCache = new WeakMap<SyncDatabase, boolean>()

export function hasItemsProjectIdColumn(db: SyncDatabase): boolean {
  const cached = projectIdColumnCache.get(db)
  if (cached === true) {
    return true
  }
  const exists = Boolean(
    db.prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'project_id'").get()
  )
  if (exists) {
    projectIdColumnCache.set(db, true)
  }
  return exists
}

/** Ensures `items.project_id` exists without incrementing `user_version` or write floor. */
export function ensureItemsProjectIdColumn(db: SyncDatabase): void {
  if (!hasItemsProjectIdColumn(db)) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Another opener may have added it while this one waited for the lock.
      if (!hasItemsProjectIdColumn(db)) {
        db.exec(ITEMS_PROJECT_ID_COLUMN_SQL)
      }
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }
  db.exec(ITEMS_PROJECT_ID_INDEX_SQL)
}

export function insertBotItemRow(
  db: SyncDatabase,
  hasProjectCol: boolean,
  uid: string,
  nextNumber: number,
  input: BotItemAddInput,
  normalizedProjectId: string | null,
  now: number
): void {
  const accounts = input.actsForAccounts
    ? JSON.stringify([...new Set(input.actsForAccounts)].toSorted())
    : null
  const madeBy = input.madeBy ? JSON.stringify(input.madeBy) : null
  const source = JSON.stringify(input.source)
  if (hasProjectCol) {
    db.prepare(
      `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, acts_for_accounts,
         project_id, title, description, done_means, status, version, last_event_id, last_activity_at,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
    ).run(
      uid,
      nextNumber,
      input.ownerBotId,
      input.chatId,
      source,
      madeBy,
      accounts,
      normalizedProjectId,
      input.title,
      input.description ?? null,
      input.doneMeans ?? null,
      input.status,
      now,
      now,
      now
    )
    return
  }
  db.prepare(
    `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, acts_for_accounts,
       title, description, done_means, status, version, last_event_id, last_activity_at,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
  ).run(
    uid,
    nextNumber,
    input.ownerBotId,
    input.chatId,
    source,
    madeBy,
    accounts,
    input.title,
    input.description ?? null,
    input.doneMeans ?? null,
    input.status,
    now,
    now,
    now
  )
}

export function readKanbanBotItems(
  db: SyncDatabase,
  columnsItems: string,
  options: {
    botIds: readonly string[]
    recentDoneSince: number
    includeArchivedDone?: boolean
    limit?: number
  },
  mapRow: (row: SqliteRow) => BotItemRecord
): { items: BotItemRecord[]; archivedDoneCount: number } {
  if (options.botIds.length === 0) {
    return { items: [], archivedDoneCount: 0 }
  }
  const botIdsJson = JSON.stringify(options.botIds)
  const limit = Math.max(1, Math.min(options.limit ?? 500, 1000))
  const openRows = db
    .prepare(
      `SELECT ${columnsItems} FROM items
       WHERE owner_bot_id IN (SELECT value FROM json_each(?))
         AND acts_for_accounts IS NULL
         AND status IN ('needs_you', 'working', 'planned', 'waiting')
       ORDER BY last_activity_at DESC, number DESC
       LIMIT ?`
    )
    .all(botIdsJson, limit)
    .map(mapRow)

  const archivedRow = db
    .prepare(
      `SELECT COUNT(*) AS count FROM items
       WHERE owner_bot_id IN (SELECT value FROM json_each(?))
         AND acts_for_accounts IS NULL
         AND status = 'done'
         AND COALESCE(closed_at, updated_at, last_activity_at) < ?`
    )
    .get(botIdsJson, options.recentDoneSince)
  const archivedDoneCount = Number(archivedRow?.count ?? 0)

  const doneSql = options.includeArchivedDone
    ? `SELECT ${columnsItems} FROM items
       WHERE owner_bot_id IN (SELECT value FROM json_each(?))
         AND acts_for_accounts IS NULL
         AND status = 'done'
       ORDER BY COALESCE(closed_at, updated_at, last_activity_at) DESC, number DESC
       LIMIT ?`
    : `SELECT ${columnsItems} FROM items
       WHERE owner_bot_id IN (SELECT value FROM json_each(?))
         AND acts_for_accounts IS NULL
         AND status = 'done'
         AND COALESCE(closed_at, updated_at, last_activity_at) >= ?
       ORDER BY COALESCE(closed_at, updated_at, last_activity_at) DESC, number DESC
       LIMIT ?`
  const doneRows = (
    options.includeArchivedDone
      ? db.prepare(doneSql).all(botIdsJson, limit)
      : db.prepare(doneSql).all(botIdsJson, options.recentDoneSince, limit)
  ).map(mapRow)

  return { items: [...openRows, ...doneRows], archivedDoneCount }
}
