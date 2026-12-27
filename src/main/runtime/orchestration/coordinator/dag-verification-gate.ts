// Transactional DAG verification and git_worktree integration-node convergence rules (SRC-16).
import type { OrchestrationDb } from '../db/orchestration-db'
import type { TaskRow } from '../db/task-row-record'

export type TaskUnlockBlockReason =
  | 'dependency_incomplete'
  | 'verification_not_satisfied'
  | 'missing_integration_node'

export type TaskUnlockEvaluation = {
  canUnlock: boolean
  reason: TaskUnlockBlockReason | null
  blockingTaskIds: string[]
}

/**
 * Returns true when a task's verification_status satisfies its mandate tier:
 * - M1_READ_AND_REPORT: `step1_passed` or `verified`
 * - M2_REVERSIBLE_ROUTINE / M3_HIGH_IMPACT_GATED: `verified`
 */
export function isTaskVerificationSatisfied(
  task: Pick<TaskRow, 'mandate_tier' | 'verification_status'>
): boolean {
  if (task.mandate_tier === 'M1_READ_AND_REPORT') {
    return task.verification_status === 'step1_passed' || task.verification_status === 'verified'
  }
  return task.verification_status === 'verified'
}

function taskHasWatchdogLease(db: OrchestrationDb, taskId: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 FROM cross_bot_watchdog_leases l
       JOIN dispatch_contexts d ON d.id = l.dispatch_id
       WHERE d.task_id = ? LIMIT 1`
    )
    .get(taskId)
  return Boolean(row)
}

/**
 * Determines whether a task is subject to harness verification gating before unlocking `--deps`.
 * Governed whenever mandate_tier is M2+, verification_status is rejected, primary_surface_kind
 * is non-chat, a watchdog lease exists for the task, or explicit strict gating is requested.
 */
export function isTaskVerificationGoverned(
  db: OrchestrationDb,
  task: Pick<TaskRow, 'id' | 'mandate_tier' | 'verification_status' | 'primary_surface_kind'>,
  strict = false
): boolean {
  if (strict) {
    return true
  }
  if (task.verification_status === 'rejected') {
    return true
  }
  if (task.mandate_tier !== 'M1_READ_AND_REPORT') {
    return true
  }
  if (task.primary_surface_kind !== 'chat_only') {
    return true
  }
  return taskHasWatchdogLease(db, task.id)
}

/**
 * Evaluates whether a pending downstream task can be promoted to `ready`:
 * 1) Every upstream dep must be `completed`
 * 2) Every governed upstream dep must satisfy its mandate verification tier
 * 3) Fan-in of >= 2 parallel `git_worktree` deps requires `is_integration_node === 1`
 */
export function evaluateDependentTaskUnlock(
  db: OrchestrationDb,
  task: Pick<TaskRow, 'id' | 'deps' | 'is_integration_node'>,
  options: { strictVerification?: boolean } = {}
): TaskUnlockEvaluation {
  let deps: string[] = []
  try {
    const parsed: unknown = JSON.parse(task.deps)
    deps = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    deps = []
  }

  const incomplete: string[] = []
  const unverified: string[] = []
  const gitWorktreeDepIds: string[] = []

  for (const depId of deps) {
    const dep = db.getTask(depId)
    if (!dep || dep.status !== 'completed') {
      incomplete.push(depId)
      continue
    }
    if (dep.primary_surface_kind === 'git_worktree') {
      gitWorktreeDepIds.push(dep.id)
    }
    if (
      isTaskVerificationGoverned(db, dep, options.strictVerification === true) &&
      !isTaskVerificationSatisfied(dep)
    ) {
      unverified.push(dep.id)
    }
  }

  if (incomplete.length > 0) {
    return { canUnlock: false, reason: 'dependency_incomplete', blockingTaskIds: incomplete }
  }
  if (unverified.length > 0) {
    return { canUnlock: false, reason: 'verification_not_satisfied', blockingTaskIds: unverified }
  }
  if (gitWorktreeDepIds.length >= 2 && Number(task.is_integration_node) !== 1) {
    return {
      canUnlock: false,
      reason: 'missing_integration_node',
      blockingTaskIds: gitWorktreeDepIds
    }
  }
  return { canUnlock: true, reason: null, blockingTaskIds: [] }
}
