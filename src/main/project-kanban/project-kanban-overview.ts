import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  classifyKanbanColumn,
  compareKanbanCards,
  deriveKanbanCardDeliverables,
  deriveKanbanCardProgress,
  deriveKanbanCardSummary,
  PROJECT_KANBAN_RECENT_DONE_WINDOW_MS,
  resolveEffectiveProjectId
} from '../../shared/project-kanban/project-kanban-projection'
import type {
  ProjectKanbanBot,
  ProjectKanbanCard,
  ProjectKanbanOverview,
  ProjectKanbanProject
} from '../../shared/project-kanban/project-kanban-types'
import type { BotItem } from '../../shared/bots/bot-items'
import type { Bot } from '../../shared/bot-types'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { Automation } from '../../shared/automations/automation-definition'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { inspectProjectMdMetadata, resolvePrimaryLocalProjectRoot } from './project-md'
import {
  buildRepoToProjectMap,
  countActiveAutomationsByProject,
  inspectLinkedDispatchContext,
  resolveProjectKind
} from './project-kanban-overview-attribution'

export type ProjectKanbanOverviewDeps = {
  listProjects: () => readonly Project[]
  listVisibleRepos: () => readonly Repo[]
  listVisibleProjectHostSetups: () => readonly ProjectHostSetup[]
  listAutomations: () => readonly Automation[]
  listBots: () => readonly Bot[]
  botsEnabled: () => boolean
  getOrchestrationDbIfAvailable: () => OrchestrationDb | null
  readKanbanItems: (options: {
    botIds: readonly string[]
    recentDoneSince: number
    includeArchivedDone: boolean
  }) => Promise<{ items: BotItem[]; archivedDoneCount: number }>
}

export async function buildProjectKanbanOverview(
  deps: ProjectKanbanOverviewDeps,
  options: { includeArchivedDone?: boolean; now?: number } = {}
): Promise<ProjectKanbanOverview> {
  const now = options.now ?? Date.now()
  const includeArchivedDone = options.includeArchivedDone === true
  const rawProjects = deps.listProjects()
  const repos = deps.listVisibleRepos()
  const hostSetups = deps.listVisibleProjectHostSetups()
  const automations = deps.listAutomations()
  const rawBots = deps.botsEnabled() ? deps.listBots() : []

  const reposById = new Map(repos.map((repo) => [repo.id, repo]))
  const botsById = new Map(rawBots.map((bot) => [bot.id, bot]))
  const repoToProject = buildRepoToProjectMap(rawProjects, hostSetups)
  const knownProjectIds = new Set(rawProjects.map((project) => project.id))

  const automationCounts = countActiveAutomationsByProject(
    automations,
    botsById,
    repoToProject,
    knownProjectIds
  )

  const boundBotsByProject = new Map<string, string[]>()
  for (const bot of rawBots) {
    if (bot.projectId && knownProjectIds.has(bot.projectId)) {
      const list = boundBotsByProject.get(bot.projectId) ?? []
      list.push(bot.id)
      boundBotsByProject.set(bot.projectId, list)
    }
  }

  const projects: ProjectKanbanProject[] = await Promise.all(
    rawProjects.map(async (project) => {
      const rootPath = resolvePrimaryLocalProjectRoot(project, reposById, hostSetups)
      const md = await inspectProjectMdMetadata(rootPath, project.config?.instructionsPath)
      return {
        id: project.id,
        name: project.displayName,
        kind: resolveProjectKind(project, reposById, hostSetups),
        rootPath,
        badgeColor: project.badgeColor,
        hasProjectMd: md.hasProjectMd,
        projectMdPath: md.projectMdPath,
        projectMdExcerpt: md.projectMdExcerpt,
        instructionsPath: project.config?.instructionsPath ?? null,
        activeAutomationCount: automationCounts.get(project.id) ?? 0,
        boundBotIds: boundBotsByProject.get(project.id) ?? []
      }
    })
  )

  const bots: ProjectKanbanBot[] = rawBots.map((bot) => ({
    id: bot.id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: bot.name,
    avatar: bot.avatar ?? null,
    avatarColor: bot.avatarColor ?? null,
    avatarOutfit: bot.avatarOutfit ?? null,
    ...(bot.avatarRevision !== undefined ? { avatarRevision: bot.avatarRevision } : {}),
    agent: bot.agent,
    projectId: bot.projectId && knownProjectIds.has(bot.projectId) ? bot.projectId : null,
    paused: Boolean(bot.paused),
    folderWorkspaceId: bot.folderWorkspaceId,
    chatSessionId: bot.chatSessionId ?? null
  }))

  const recentDoneSince = now - PROJECT_KANBAN_RECENT_DONE_WINDOW_MS
  const { items, archivedDoneCount } =
    rawBots.length > 0
      ? await deps.readKanbanItems({
          botIds: rawBots.map((bot) => bot.id),
          recentDoneSince,
          includeArchivedDone
        })
      : { items: [], archivedDoneCount: 0 }

  const orchestrationDb = deps.getOrchestrationDbIfAvailable()
  const runStepCache = new Map<string, { completed: number; total: number } | null>()

  const cards: ProjectKanbanCard[] = []
  let needsYouCount = 0
  let inProgressCount = 0
  let queuedCount = 0
  let recentDoneCount = 0

  for (const item of items) {
    const classification = classifyKanbanColumn(item, now, includeArchivedDone)
    if (!classification) {
      continue
    }
    const ownerBot = botsById.get(item.owner.botId)
    const { dispatchProjectId, orchestrationSteps } = inspectLinkedDispatchContext(
      orchestrationDb,
      item,
      repoToProject,
      runStepCache
    )
    const effectiveProjectId = resolveEffectiveProjectId({
      itemProjectId: item.projectId ?? null,
      botProjectId: ownerBot?.projectId ?? null,
      linkedDispatchProjectId: dispatchProjectId,
      knownProjectIds
    })

    const collaboratorIds: string[] = []
    if (item.madeBy && item.madeBy.botId !== item.owner.botId && botsById.has(item.madeBy.botId)) {
      collaboratorIds.push(item.madeBy.botId)
    }

    const elapsedSinceAt =
      classification.column === 'recent_done'
        ? (item.closedAt ?? item.updatedAt)
        : item.lastActivityAt

    const card: ProjectKanbanCard = {
      uid: item.uid,
      number: item.number,
      title: item.title,
      summary: deriveKanbanCardSummary(item),
      column: classification.column,
      isArchivedDone: classification.isArchivedDone,
      isSnoozed: classification.isSnoozed,
      effectiveProjectId,
      explicitProjectId: item.projectId ?? null,
      ownerBotId: item.owner.botId,
      collaboratorBotIds: collaboratorIds,
      progress: deriveKanbanCardProgress(item, orchestrationSteps),
      deliverables: deriveKanbanCardDeliverables(item.links),
      elapsedSinceAt,
      item
    }
    cards.push(card)

    if (classification.column === 'needs_you') {
      needsYouCount += 1
    } else if (classification.column === 'in_progress') {
      inProgressCount += 1
    } else if (classification.column === 'queued') {
      queuedCount += 1
    } else if (!classification.isArchivedDone) {
      recentDoneCount += 1
    }
  }

  cards.sort(compareKanbanCards)

  return {
    generatedAt: now,
    includeArchivedDone,
    projects,
    bots,
    cards,
    summary: {
      needsYouCount,
      inProgressCount,
      queuedCount,
      recentDoneCount,
      archivedDoneCount
    }
  }
}

export function createRuntimeKanbanOverviewDeps(
  runtime: OrcaRuntimeService
): ProjectKanbanOverviewDeps {
  return {
    listProjects: () => runtime.listProjects(),
    listVisibleRepos: () => runtime.listVisibleRepos(),
    listVisibleProjectHostSetups: () => runtime.listVisibleProjectHostSetups(),
    listAutomations: () => runtime.listAutomations(),
    listBots: () => runtime.bots.list(),
    botsEnabled: () => runtime.bots.enabled(),
    getOrchestrationDbIfAvailable: () => {
      try {
        return runtime.getOrchestrationDb()
      } catch {
        return null
      }
    },
    readKanbanItems: async ({ botIds, recentDoneSince, includeArchivedDone }) => {
      const store = await runtime.botItems.existingStore(false)
      if (!store) {
        return { items: [], archivedDoneCount: 0 }
      }
      const { items: records, archivedDoneCount } = await store.listForKanban({
        botIds,
        recentDoneSince,
        includeArchivedDone
      })
      const views = await runtime.botItems.views(records, false)
      return { items: views, archivedDoneCount }
    }
  }
}
