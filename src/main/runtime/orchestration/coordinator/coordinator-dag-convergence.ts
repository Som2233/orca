import type { OrchestrationDb } from '../db/orchestration-db'
import { totalTaskCount } from '../db/tasks/task-status-queries'
import { evaluateDependentTaskUnlock } from './dag-verification-gate'

export type DagConvergence = 'empty' | 'all-done' | 'active'

export function evaluateDagConvergence(
  db: OrchestrationDb,
  onLog: (msg: string) => void
): DagConvergence {
  const counts = db.countTasksByStatus()
  if (totalTaskCount(counts) === 0) {
    return 'empty'
  }

  const pendingTasks = db.listTasks({ status: 'pending' })
  const verificationBlocked = pendingTasks.filter(
    (task) => evaluateDependentTaskUnlock(db, task).reason === 'verification_not_satisfied'
  )
  const missingIntegration = pendingTasks.filter(
    (task) => evaluateDependentTaskUnlock(db, task).reason === 'missing_integration_node'
  )

  const active = counts.ready + counts.dispatched + counts.pending
  if (active === 0 && counts.blocked === 0) {
    return 'all-done'
  }

  if (counts.ready === 0 && counts.dispatched === 0) {
    if (missingIntegration.length > 0) {
      onLog(
        `Stuck: ${missingIntegration.length} pending fan-in task(s) require is_integration_node=1 for parallel git_worktree dependencies.`
      )
    } else if (verificationBlocked.length > 0) {
      onLog(
        `Waiting: ${verificationBlocked.length} pending task(s) are gated on upstream verification (step1_passed/verified).`
      )
    } else if (counts.blocked > 0) {
      onLog(
        `Stuck: ${counts.blocked} tasks blocked with no active tasks. Resolve decision gates to continue.`
      )
    }
  }

  return 'active'
}
