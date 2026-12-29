import { cancelSameSessionWatchdogTimers } from '../../../../bots/execution-surface-session-fencing'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { OrchestrationError } from '../../orchestration-error'
import { cancelRuntimeWatchdogLease } from '../../workers/turn-stops/harness-rpc-activity-registry'
import type { OrchestrationDb } from '../orchestration-db'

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
  coordinatorHandle: string | null
  notificationMessageId: string | null
}

function readRowObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  return Object.fromEntries(Object.entries(raw))
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function updateTaskReassignmentForHandBack(
  orchestrationDb: OrchestrationDb,
  taskId: string | null,
  reason: HandBackReason
): { reassignmentCount: number | null; escalated: boolean } {
  if (!taskId) {
    return { reassignmentCount: null, escalated: false }
  }
  const db = orchestrationDb.db
  const countsTowardReassignment = reason === 'misrouted' || reason === 'out_of_scope'
  if (countsTowardReassignment) {
    db.prepare('UPDATE tasks SET reassignment_count = reassignment_count + 1 WHERE id = ?').run(
      taskId
    )
  }
  const taskRow = readRowObject(
    db.prepare('SELECT reassignment_count FROM tasks WHERE id = ?').get(taskId)
  )
  const reassignmentCount =
    typeof taskRow?.reassignment_count === 'number'
      ? taskRow.reassignment_count
      : countsTowardReassignment
        ? 1
        : 0
  const escalated = countsTowardReassignment && reassignmentCount >= MAX_TASK_REASSIGNMENTS
  if (escalated) {
    db.prepare(
      `UPDATE tasks SET status = 'blocked'
       WHERE id = ? AND status NOT IN ('completed', 'failed')`
    ).run(taskId)
  }
  return { reassignmentCount, escalated }
}

function pauseLeaseForAuthChallenge(
  orchestrationDb: OrchestrationDb,
  askId: string,
  leaseRow: Record<string, unknown> | null,
  now: number
): { leasePaused: boolean; leaseEpoch: number | null } {
  const leaseState = optionalText(leaseRow?.state)
  const leaseEpochBefore = typeof leaseRow?.lease_epoch === 'number' ? leaseRow.lease_epoch : null
  if (!leaseRow || leaseEpochBefore === null) {
    return { leasePaused: false, leaseEpoch: leaseEpochBefore }
  }
  if (leaseState === 'active' || leaseState === 'nudged') {
    orchestrationDb.db
      .prepare(
        `UPDATE cross_bot_watchdog_leases
         SET state = 'paused_auth_challenge',
             bound_turn_id = NULL,
             lease_epoch = lease_epoch + 1,
             heartbeat_at = ?,
             updated_at = ?
         WHERE ask_id = ?`
      )
      .run(now, now, askId)
    return { leasePaused: true, leaseEpoch: leaseEpochBefore + 1 }
  }
  return {
    leasePaused: leaseState === 'paused_auth_challenge',
    leaseEpoch: leaseEpochBefore
  }
}

function insertHandBackCoordinatorNotification(
  orchestrationDb: OrchestrationDb,
  input: {
    askId: string
    reason: HandBackReason
    note: string | null
    senderHandle: string
    targetHandle: string | null
    runId: string | null
    threadId: string
    replyTo: string | undefined
    taskId: string | null
    dispatchId: string | null
    reassignmentCount: number | null
    escalated: boolean
    leasePaused: boolean
    leaseEpoch: number | null
    surfaceLockKey: string | null
  }
): { coordinatorHandle: string | null; notificationMessageId: string | null } {
  if (!input.targetHandle) {
    return { coordinatorHandle: null, notificationMessageId: null }
  }
  const notificationBody = [
    `Task ask ${input.askId} handed back (${input.reason}).`,
    ...(input.note ? [`Note: ${input.note}`] : []),
    ...(input.leasePaused
      ? [
          `Lease paused (epoch ${input.leaseEpoch ?? 1}); exclusive lock ${input.surfaceLockKey ?? 'none'} remains held.`
        ]
      : []),
    ...(input.escalated ? ['Reassignment limit reached; task escalated to blocked.'] : [])
  ].join(' ')
  const stored = orchestrationDb.insertMessage({
    from: input.senderHandle,
    to: input.targetHandle,
    type: 'escalation',
    subject: `Handback (${input.reason}): ${input.askId}`,
    body: notificationBody,
    threadId: input.threadId,
    replyTo: input.replyTo,
    runId: input.runId ?? undefined,
    payload: JSON.stringify({
      kind: 'orchestration_handback',
      askId: input.askId,
      reason: input.reason,
      note: input.note,
      taskId: input.taskId,
      dispatchId: input.dispatchId,
      reassignmentCount: input.reassignmentCount,
      escalated: input.escalated,
      leasePaused: input.leasePaused,
      leaseEpoch: input.leaseEpoch,
      surfaceLockKey: input.surfaceLockKey
    })
  })
  return { coordinatorHandle: stored.to_handle, notificationMessageId: stored.id }
}

/**
 * Records a worker handback (`misrouted`, `out_of_scope`, or `auth_challenge`).
 * - Only `misrouted` and `out_of_scope` increment `tasks.reassignment_count` (tripping escalation
 *   at `>= 2`); `auth_challenge` pauses the lease while keeping `surface_lock_key` held without
 *   incrementing `reassignment_count`.
 * - Closes any pending `question_threads` row for the ask and persists a coordinator-visible
 *   handback notification message so the coordinator wakes immediately after commit.
 */
export function recordOrchestrationHandBack(
  orchestrationDb: OrchestrationDb,
  input: {
    askId: string
    reason: HandBackReason
    note?: string
    from?: string
    now?: number
  }
): OrchestrationHandBackResult {
  const now = input.now ?? Date.now()
  const db = orchestrationDb.db
  const outcome = runLifecycleWriteTransaction(db, 'orchestration_handback', () => {
    const leaseRow = readRowObject(
      db
        .prepare(
          `SELECT ask_id, dispatch_id, target_bot, target_chat_id, orca_session_id,
                  state, lease_epoch, surface_lock_key
           FROM cross_bot_watchdog_leases
           WHERE ask_id = ?`
        )
        .get(input.askId)
    )
    const questionRow = readRowObject(
      db
        .prepare(
          'SELECT message_id, run_id, dispatch_id, status FROM question_threads WHERE message_id = ?'
        )
        .get(input.askId)
    )
    const messageRow = readRowObject(
      db
        .prepare('SELECT id, run_id, to_handle, from_handle, thread_id FROM messages WHERE id = ?')
        .get(input.askId)
    )

    if (!leaseRow && !questionRow && !messageRow) {
      throw new OrchestrationError(
        'ask_not_found',
        `Orchestration ask ${input.askId} was not found.`
      )
    }

    const surfaceLockKey = optionalText(leaseRow?.surface_lock_key)
    const dispatchId =
      optionalText(leaseRow?.dispatch_id) ?? optionalText(questionRow?.dispatch_id) ?? null
    const dispatchRow = dispatchId
      ? readRowObject(
          db.prepare('SELECT task_id, run_id FROM dispatch_contexts WHERE id = ?').get(dispatchId)
        )
      : null
    const taskId = optionalText(dispatchRow?.task_id)
    const dispatchRunId = optionalText(dispatchRow?.run_id)

    const { reassignmentCount, escalated } = updateTaskReassignmentForHandBack(
      orchestrationDb,
      taskId,
      input.reason
    )
    const leaseOutcome =
      input.reason === 'auth_challenge'
        ? pauseLeaseForAuthChallenge(orchestrationDb, input.askId, leaseRow, now)
        : {
            leasePaused: false,
            leaseEpoch: typeof leaseRow?.lease_epoch === 'number' ? leaseRow.lease_epoch : null
          }

    if (questionRow && optionalText(questionRow.status) === 'pending') {
      db.prepare(
        `UPDATE question_threads
         SET status = 'closed', closed_at = datetime('now')
         WHERE message_id = ? AND status = 'pending'`
      ).run(input.askId)
    }
    if (dispatchId) {
      db.prepare(
        `UPDATE scope_anchor_bindings
         SET status = 'handed_back', updated_at = ?
         WHERE last_dispatch_id = ? AND status = 'active'`
      ).run(new Date(now).toISOString(), dispatchId)
    }

    const note = input.note?.trim() || null
    const runId =
      optionalText(messageRow?.run_id) ?? optionalText(questionRow?.run_id) ?? dispatchRunId
    const targetHandle = optionalText(messageRow?.from_handle) ?? (runId ? `run:${runId}` : null)
    const senderHandle =
      input.from?.trim() ||
      optionalText(messageRow?.to_handle) ||
      optionalText(leaseRow?.target_chat_id) ||
      (dispatchId ? `dispatch:${dispatchId}` : 'system')
    const { coordinatorHandle, notificationMessageId } = insertHandBackCoordinatorNotification(
      orchestrationDb,
      {
        askId: input.askId,
        reason: input.reason,
        note,
        senderHandle,
        targetHandle,
        runId,
        threadId: optionalText(messageRow?.thread_id) ?? input.askId,
        replyTo: messageRow ? input.askId : undefined,
        taskId,
        dispatchId,
        reassignmentCount,
        escalated,
        leasePaused: leaseOutcome.leasePaused,
        leaseEpoch: leaseOutcome.leaseEpoch,
        surfaceLockKey
      }
    )

    const targetBot = optionalText(leaseRow?.target_bot)
    return {
      result: {
        askId: input.askId,
        reason: input.reason,
        note,
        taskId,
        dispatchId,
        reassignmentCount,
        escalated,
        leasePaused: leaseOutcome.leasePaused,
        leaseEpoch: leaseOutcome.leaseEpoch,
        surfaceLockKey,
        coordinatorHandle,
        notificationMessageId
      },
      leaseSessionRef: targetBot
        ? {
            askId: input.askId,
            targetBot,
            targetChatId: optionalText(leaseRow?.target_chat_id),
            orcaSessionId: optionalText(leaseRow?.orca_session_id)
          }
        : null
    }
  })
  if (outcome.result.leasePaused) {
    if (outcome.leaseSessionRef) {
      cancelSameSessionWatchdogTimers(orchestrationDb, outcome.leaseSessionRef)
    } else {
      cancelRuntimeWatchdogLease(orchestrationDb, input.askId)
    }
  }
  return outcome.result
}
