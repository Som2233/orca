import { isFolderRepo } from '../../shared/repository/repo-kind'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { BotItem } from '../../shared/bots/bot-items'
import type { Bot } from '../../shared/bot-types'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { Automation } from '../../shared/automations/automation-definition'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

export function buildRepoToProjectMap(
  projects: readonly Project[],
  hostSetups: readonly ProjectHostSetup[]
): Map<string, string> {
  const map = new Map<string, string>()
  for (const project of projects) {
    for (const repoId of project.sourceRepoIds ?? []) {
      if (!map.has(repoId)) {
        map.set(repoId, project.id)
      }
    }
    for (const member of project.members ?? []) {
      if (member.repoId && !map.has(member.repoId)) {
        map.set(member.repoId, project.id)
      }
    }
  }
  for (const setup of hostSetups) {
    if (setup.repoId && !map.has(setup.repoId)) {
      map.set(setup.repoId, setup.projectId)
    }
  }
  return map
}

export function resolveProjectKind(
  project: Project,
  reposById: ReadonlyMap<string, Repo>,
  hostSetups: readonly ProjectHostSetup[]
): 'git' | 'folder' {
  if (project.members && project.members.length > 0) {
    return project.members.some((member) => member.kind === 'git') ? 'git' : 'folder'
  }
  if (project.kind === 'folder') {
    return 'folder'
  }
  for (const repoId of project.sourceRepoIds ?? []) {
    const repo = reposById.get(repoId)
    if (repo) {
      return isFolderRepo(repo) ? 'folder' : 'git'
    }
  }
  for (const setup of hostSetups) {
    if (setup.projectId === project.id && setup.kind) {
      return setup.kind === 'folder' ? 'folder' : 'git'
    }
  }
  return 'git'
}

export function countActiveAutomationsByProject(
  automations: readonly Automation[],
  botsById: ReadonlyMap<string, Bot>,
  repoToProject: ReadonlyMap<string, string>,
  knownProjectIds: ReadonlySet<string>
): Map<string, number> {
  const counts = new Map<string, number>()
  const increment = (projectId: string | null | undefined): void => {
    if (!projectId || !knownProjectIds.has(projectId)) {
      return
    }
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1)
  }

  for (const automation of automations) {
    if (!automation.enabled) {
      continue
    }
    const directProjectId = automation.runContext?.projectId
    if (directProjectId && knownProjectIds.has(directProjectId)) {
      increment(directProjectId)
      continue
    }
    const runRepoId = automation.runContext?.repoId ?? automation.projectId
    if (runRepoId) {
      const fromRepo = repoToProject.get(runRepoId)
      if (fromRepo) {
        increment(fromRepo)
        continue
      }
      if (knownProjectIds.has(runRepoId)) {
        increment(runRepoId)
        continue
      }
    }
    if (automation.bot?.botId) {
      const botProjectId = botsById.get(automation.bot.botId)?.projectId
      if (botProjectId) {
        increment(botProjectId)
      }
    }
  }
  return counts
}

export function inspectLinkedDispatchContext(
  db: OrchestrationDb | null,
  item: BotItem,
  repoToProject: ReadonlyMap<string, string>,
  runStepCache: Map<string, { completed: number; total: number } | null>
): {
  dispatchProjectId: string | null
  orchestrationSteps: { completed: number; total: number } | null
} {
  if (!db) {
    return { dispatchProjectId: null, orchestrationSteps: null }
  }
  let dispatchProjectId: string | null = null
  let orchestrationSteps: { completed: number; total: number } | null = null

  for (const link of item.links) {
    if (link.kind !== 'dispatch') {
      continue
    }
    const dispatchId = link.latest ?? link.ref
    if (!dispatchProjectId) {
      const worker = db.getWorkerDispatch(dispatchId) ?? db.getWorkerDispatch(link.ref)
      const worktreeId = worker?.worktree_id ?? null
      const parsed = worktreeId ? splitWorktreeId(worktreeId) : null
      if (parsed?.repoId) {
        dispatchProjectId = repoToProject.get(parsed.repoId) ?? null
      }
    }
    if (!orchestrationSteps) {
      const dispatchRow =
        db.getDispatchContextById(dispatchId) ?? db.getDispatchContextById(link.ref)
      const runId = dispatchRow?.run_id
      if (runId) {
        if (!runStepCache.has(runId)) {
          try {
            const rows = db.db.prepare('SELECT status FROM tasks WHERE run_id = ?').all(runId)
            if (rows.length > 1) {
              const completed = rows.filter((row) => row.status === 'completed').length
              runStepCache.set(runId, { completed, total: rows.length })
            } else {
              runStepCache.set(runId, null)
            }
          } catch {
            runStepCache.set(runId, null)
          }
        }
        orchestrationSteps = runStepCache.get(runId) ?? null
      }
    }
    if (dispatchProjectId && orchestrationSteps) {
      break
    }
  }

  return { dispatchProjectId, orchestrationSteps }
}
