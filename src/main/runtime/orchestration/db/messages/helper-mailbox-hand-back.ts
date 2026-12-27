import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { noteRoutedMessagesToRunMailbox } from './run-mailbox-audience-cache'

export const HAND_BACK_REASONS = ['misrouted', 'out_of_scope', 'auth_challenge'] as const
export type HandBackReason = (typeof HAND_BACK_REASONS)[number]
const MAX_TASK_REASSIGNMENTS = 2

export type OrchestrationHandBackResult = {
  askId: string
  reason: HandBackReason
  note: string | null
  taskId: string | null
  dispatchId: string | null
  reassignmentCount: number | null
  escalated: boolean
  leasePaused: boolean
  leaseEpoch: number | null
  surfaceLockKey: string | null
}

/** Mail a settling helper creator never handled, now owned by its Run's mailbox. */
export type MailHandBack = { mailbox: string; messageIds: string[]; types: string[] }

/** Mailbox ownership is authoritative; payload and sender fields can be absent. Unary + keeps the
 *  planner on the mailbox index, and each candidate's question is looked up by its id, so neither the
 *  Run's mail nor its questions are walked. */
export const HELPER_MAIL_HAND_BACK_SQL = `SELECT id, type FROM messages
  WHERE +run_id = ? AND to_handle = ? AND (
    (read = 0 AND delivery_contract = 'current_delivery'
      AND type IN ('worker_done', 'escalation', 'status'))
    OR EXISTS (
      SELECT 1 FROM question_threads q
      WHERE q.message_id = messages.id AND q.run_id = messages.run_id AND q.status = 'pending'))`

/** Transfer unread reports and unanswered helper questions, including read ones, to the settled creator's Run. */
export function handHelperMailToRun(db: OrchestrationDb, dispatchId: string): void {
  // Every settlement runs this; fetch only the needed Run id.
  const runId = db.db
    .prepare('SELECT run_id FROM dispatch_contexts WHERE id = ?')
    .get(dispatchId)?.run_id
  if (typeof runId !== 'string') {
    return
  }
  // A Dispatch that never started a helper has no helper mail to hand back: skip the mailbox read.
  if (
    !db.db
      .prepare(
        // Unary + keeps the stat-less planner on the creator index; the Run index ties with it.
        'SELECT 1 FROM dispatch_contexts WHERE creator_dispatch_id = ? AND +run_id = ? LIMIT 1'
      )
      .get(dispatchId, runId)
  ) {
    return
  }
  const mailbox = `dispatch:${dispatchId}`
  const rows = db.db.prepare(HELPER_MAIL_HAND_BACK_SQL).all(runId, mailbox)
  if (rows.length === 0) {
    return
  }
  const handBack: MailHandBack = {
    mailbox: `run:${runId}`,
    messageIds: rows.map((row) => String(row.id)),
    types: [...new Set(rows.map((row) => String(row.type)))]
  }
  // Clear old delivery and pointer stamps so the Run can see transferred rows.
  db.db
    .prepare(
      `UPDATE messages
       SET to_handle = ?, read = 0, delivered_at = NULL, pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE id IN (SELECT value FROM json_each(?))`
    )
    .run(handBack.mailbox, JSON.stringify(handBack.messageIds))
  db.fenceUnacknowledgedMailboxDeliveries(mailbox)
  noteRoutedMessagesToRunMailbox(db, handBack.mailbox, handBack.messageIds)
  dropReaderlessRunQuestions(db, runId)
  db.pendingMailHandBacks.push(handBack)
  if (db.pendingMailHandBacks.length === 1) {
    // Synchronous settlement lets this microtask run after the outermost commit or rollback.
    queueMicrotask(() => {
      for (const pending of db.pendingMailHandBacks.splice(0)) {
        db.mailHandBackListener?.(pending)
      }
    })
  }
}

// Keep the transferred IDs as the outer loop even if this Run has an indexed unread inbox.
export const COMMITTED_HAND_BACK_TYPES_SQL = `SELECT DISTINCT m.type
  FROM json_each(?1) AS transferred CROSS JOIN messages m ON m.id = transferred.value
  WHERE m.to_handle = ?2 AND m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND (m.type <> 'question' OR EXISTS (
      SELECT 1 FROM question_threads q WHERE q.message_id = m.id AND q.status = 'pending'))`

/** The types of handed-back rows the Run still owes attention to, read after the settlement. */
export function committedHandBackTypes(db: OrchestrationDb, handBack: MailHandBack): string[] {
  return db.db
    .prepare(COMMITTED_HAND_BACK_TYPES_SQL)
    .all(JSON.stringify(handBack.messageIds), handBack.mailbox)
    .map((row) => String(row.type))
}

/** The Run mail a helper creator's settlement may have handed back that still owes attention. */
export function handBackReplayTargets(db: OrchestrationDb, dispatchId: string) {
  return db.db
    .prepare(
      `SELECT DISTINCT m.to_handle AS mailbox, m.type FROM dispatch_contexts AS d
       JOIN messages AS m ON m.to_handle = 'run:' || d.run_id
       WHERE d.id = ? AND m.read = 0 AND m.delivery_contract = 'current_delivery'
         AND EXISTS (SELECT 1 FROM dispatch_contexts AS h
           WHERE h.creator_dispatch_id = d.id AND +h.run_id = d.run_id)
         AND (m.type IN ('worker_done', 'escalation', 'status') OR (m.type = 'question'
           AND m.id IN (SELECT message_id FROM question_threads
             WHERE run_id = d.run_id AND status = 'pending')))`
    )
    .all(dispatchId)
    .map((row) => ({ to: String(row.mailbox), type: String(row.type) }))
}

/**
 * Records a worker handback (`misrouted`, `out_of_scope`, or `auth_challenge`), atomically
 * incrementing `tasks.reassignment_count` (tripping escalation at `>= 2`) and freezing any
 * active watchdog lease on `auth_challenge` while keeping `surface_lock_key` held.
 */
export function recordOrchestrationHandBack(
  orchestrationDb: OrchestrationDb,
  input: {
    askId: string
    reason: HandBackReason
    note?: string
    now?: number
  }
): OrchestrationHandBackResult {
  const now = input.now ?? Date.now()
  const db = orchestrationDb.db
  return runLifecycleWriteTransaction(db, 'orchestration_handback', () => {
    const lease = db
      .prepare(
        `SELECT ask_id, dispatch_id, state, lease_epoch, surface_lock_key
         FROM cross_bot_watchdog_leases
         WHERE ask_id = ?`
      )
      .get(input.askId) as
      | {
          ask_id: string
          dispatch_id: string | null
          state: string
          lease_epoch: number
          surface_lock_key: string | null
        }
      | undefined
    const question = db
      .prepare('SELECT message_id, dispatch_id FROM question_threads WHERE message_id = ?')
      .get(input.askId) as { message_id: string; dispatch_id: string } | undefined
    const message = db
      .prepare('SELECT id, to_handle, from_handle FROM messages WHERE id = ?')
      .get(input.askId) as { id: string; to_handle: string; from_handle: string } | undefined

    if (!lease && !question && !message) {
      throw new OrchestrationError(
        'ask_not_found',
        `Orchestration ask ${input.askId} was not found.`
      )
    }

    const dispatchId = lease?.dispatch_id ?? question?.dispatch_id ?? null
    let taskId: string | null = null
    if (dispatchId) {
      const dispatchRow = db
        .prepare('SELECT task_id FROM dispatch_contexts WHERE id = ?')
        .get(dispatchId) as { task_id: string } | undefined
      taskId = dispatchRow?.task_id ?? null
    }

    let reassignmentCount: number | null = null
    let escalated = false
    if (taskId) {
      db.prepare('UPDATE tasks SET reassignment_count = reassignment_count + 1 WHERE id = ?').run(
        taskId
      )
      const taskRow = db
        .prepare('SELECT reassignment_count FROM tasks WHERE id = ?')
        .get(taskId) as { reassignment_count: number } | undefined
      reassignmentCount = taskRow?.reassignment_count ?? 1
      escalated = reassignmentCount >= MAX_TASK_REASSIGNMENTS
      if (escalated) {
        db.prepare(
          `UPDATE tasks SET status = 'blocked'
           WHERE id = ? AND status NOT IN ('completed', 'failed')`
        ).run(taskId)
      }
    }

    let leasePaused = false
    let leaseEpoch = lease?.lease_epoch ?? null
    const surfaceLockKey = lease?.surface_lock_key ?? null
    if (input.reason === 'auth_challenge' && lease) {
      if (lease.state === 'active' || lease.state === 'nudged') {
        db.prepare(
          `UPDATE cross_bot_watchdog_leases
           SET state = 'paused_auth_challenge',
               bound_turn_id = NULL,
               lease_epoch = lease_epoch + 1,
               heartbeat_at = ?,
               updated_at = ?
           WHERE ask_id = ?`
        ).run(now, now, input.askId)
        leasePaused = true
        leaseEpoch = lease.lease_epoch + 1
      } else if (lease.state === 'paused_auth_challenge') {
        leasePaused = true
      }
    }

    if (dispatchId) {
      db.prepare(
        `UPDATE scope_anchor_bindings
         SET status = 'handed_back', updated_at = ?
         WHERE last_dispatch_id = ? AND status = 'active'`
      ).run(new Date(now).toISOString(), dispatchId)
    }

    return {
      askId: input.askId,
      reason: input.reason,
      note: input.note?.trim() || null,
      taskId,
      dispatchId,
      reassignmentCount,
      escalated,
      leasePaused,
      leaseEpoch,
      surfaceLockKey
    }
  })
}
