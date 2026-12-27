import { OrchestrationError } from '../../orchestration-error'
import type { TaskRow, TaskStatus } from '../orchestration-records'
import type { TaskVerificationStatus } from '../task-row-record'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { settleActiveDispatchesForTask } from '../dispatch-context/dispatch-completion'
import { explicitTaskResult } from '../dispatch-context/dispatch-worker-result'
import type { OrchestrationDb } from '../orchestration-db'
import { remoteHoldOnTask } from '../remote-owned/remote-placements'
import { retireNeverSentReservation } from '../remote-owned/remote-placement-hold'
import { transitionLifecycleWithDb } from '../lifecycle-transition'

const UPDATE_TASK_STATUS_SAVEPOINT = 'update_task_status'

export function updateTaskStatus(
  this: OrchestrationDb,
  id: string,
  status: TaskStatus,
  requestedResult?: string
): TaskRow | undefined {
  const result = explicitTaskResult(requestedResult)
  const terminalStatus = status === 'completed' || status === 'failed'
  const requiresActiveDispatch = status === 'dispatched'
  const permitsActiveDispatch = terminalStatus || requiresActiveDispatch
  // Reserve the WAL writer before lifecycle reads to avoid a stale snapshot.
  return runLifecycleWriteTransaction(this.db, UPDATE_TASK_STATUS_SAVEPOINT, () => {
    const task = this.getTask(id)
    if (!task) {
      return undefined
    }
    const localActive = this.db
      .prepare(
        `SELECT id FROM dispatch_contexts
         WHERE task_id = ? AND status IN ('pending', 'dispatched')
         ORDER BY rowid DESC LIMIT 1`
      )
      .get(id) as { id: string } | undefined
    if (status === 'failed' || status === 'blocked') {
      retireNeverSentReservation(this, id)
    }
    // A Task placed on a paired server is held by its attempt there exactly as by a local one.
    const remote = remoteHoldOnTask(this, id)
    const remoteDispatch = { id: remote?.dispatchId ?? '(a start on a paired server)' }
    const active = localActive ?? (remote?.active ? remoteDispatch : undefined)
    // A live supervised worker forbids Task reopening; a dispatched no-op remains legal (#16904).
    const reopensUnderWorker = requiresActiveDispatch && task.status !== 'dispatched'
    const activeWorker =
      terminalStatus || reopensUnderWorker
        ? ((this.db
            .prepare(
              `SELECT active.id
             FROM dispatch_contexts active
             JOIN worker_dispatches worker ON worker.dispatch_id = active.id
             WHERE active.task_id = ? AND active.status IN ('pending', 'dispatched')
               AND worker.state NOT IN ('failed', 'succeeded', 'stopped', 'abandoned')
             ORDER BY active.rowid DESC LIMIT 1`
            )
            .get(id) as { id: string } | undefined) ??
          (remote?.liveWorker ? remoteDispatch : undefined))
        : undefined
    if (activeWorker) {
      throw new OrchestrationError(
        'task_not_startable',
        `Task ${id} cannot move to ${status} while supervised Dispatch ${activeWorker.id} is active; stop or settle its worker first.`,
        { taskId: id, dispatchId: activeWorker.id }
      )
    }
    if (requiresActiveDispatch && !active) {
      throw new OrchestrationError(
        'task_not_startable',
        `Task ${id} cannot move to dispatched without an active Dispatch.`,
        { taskId: id }
      )
    }
    if (active && !permitsActiveDispatch) {
      throw new OrchestrationError(
        'task_not_startable',
        `Task ${id} cannot move to ${status} while Dispatch ${active.id} is active.`,
        { taskId: id, dispatchId: active.id }
      )
    }
    if (task.status === status && result === undefined) {
      return task
    }
    try {
      transitionLifecycleWithDb(this.db, {
        entity: 'task',
        id,
        from: task.status,
        to: status,
        projection: {
          result: result ?? task.result,
          completed_at: terminalStatus ? new Date().toISOString() : task.completed_at
        }
      })
    } catch (error) {
      if (!(error instanceof OrchestrationError) || error.code !== 'lifecycle_conflict') {
        throw error
      }
      const current = this.getTask(id)
      // A concurrent identical update is idempotent; invalid lifecycle edges still fail.
      if (!current || current.status !== status) {
        throw error
      }
      return current
    }
    if (terminalStatus) {
      settleActiveDispatchesForTask(this, id, status, result)
    }
    if (status === 'completed') {
      this.promoteReadyTasks(id)
    }
    return this.getTask(id)
  })
}

export function updateTaskVerificationStatus(
  this: OrchestrationDb,
  id: string,
  verificationStatus: TaskVerificationStatus
): TaskRow | undefined {
  return runLifecycleWriteTransaction(this.db, 'update_task_verification_status', () => {
    const task = this.getTask(id)
    if (!task) {
      return undefined
    }
    this.db
      .prepare('UPDATE tasks SET verification_status = ? WHERE id = ?')
      .run(verificationStatus, id)
    if (
      task.status === 'completed' &&
      (verificationStatus === 'step1_passed' || verificationStatus === 'verified')
    ) {
      this.promoteReadyTasks(id)
    }
    return this.getTask(id)
  })
}

export type TaskStatusTransitionMethods = {
  updateTaskStatus: typeof updateTaskStatus
  updateTaskVerificationStatus: typeof updateTaskVerificationStatus
}

export function attachTaskStatusTransition(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { updateTaskStatus, updateTaskVerificationStatus })
}
