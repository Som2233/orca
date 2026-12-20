import {
  botItemLinksOnePerChain,
  isBotItemSnoozed,
  type BotItem,
  type BotItemLinkView
} from '../bots/bot-items'
import type {
  ProjectKanbanCard,
  ProjectKanbanColumnId,
  ProjectKanbanDeliverable,
  ProjectKanbanMilestoneProgress
} from './project-kanban-types'

export {
  buildKanbanSwimlanes,
  type ProjectKanbanBoardProjection,
  type ProjectKanbanSwimlane
} from './project-kanban-swimlanes'

export const PROJECT_KANBAN_RECENT_DONE_WINDOW_MS = 24 * 60 * 60 * 1000

export type ProjectAttributionInput = {
  itemProjectId?: string | null
  botProjectId?: string | null
  linkedDispatchProjectId?: string | null
  knownProjectIds?: ReadonlySet<string>
}

function pickProjectId(
  candidate: string | null | undefined,
  knownProjectIds?: ReadonlySet<string>
): string | null {
  const trimmed = candidate?.trim()
  if (!trimmed) {
    return null
  }
  if (knownProjectIds && knownProjectIds.size > 0 && !knownProjectIds.has(trimmed)) {
    return null
  }
  return trimmed
}

/** Smart project attribution fallback: `item.projectId ?? owningBot.projectId ?? linkedDispatchWorktreeProjectId ?? null`. */
export function resolveEffectiveProjectId(input: ProjectAttributionInput): string | null {
  return (
    pickProjectId(input.itemProjectId, input.knownProjectIds) ??
    pickProjectId(input.botProjectId, input.knownProjectIds) ??
    pickProjectId(input.linkedDispatchProjectId, input.knownProjectIds) ??
    null
  )
}

export type KanbanColumnClassification = {
  column: ProjectKanbanColumnId
  isArchivedDone: boolean
  isSnoozed: boolean
}

export function classifyKanbanColumn(
  item: Pick<BotItem, 'status' | 'snoozedUntil' | 'closedAt' | 'updatedAt' | 'lastActivityAt'>,
  now: number,
  includeArchivedDone = false
): KanbanColumnClassification | null {
  if (item.status === 'canceled') {
    return null
  }
  if (item.status === 'done') {
    const completedAt = item.closedAt ?? item.updatedAt ?? item.lastActivityAt
    const isArchivedDone = now - completedAt > PROJECT_KANBAN_RECENT_DONE_WINDOW_MS
    if (isArchivedDone && !includeArchivedDone) {
      return null
    }
    return { column: 'recent_done', isArchivedDone, isSnoozed: false }
  }
  if (isBotItemSnoozed(item, now)) {
    return { column: 'queued', isArchivedDone: false, isSnoozed: true }
  }
  if (item.status === 'needs_you') {
    return { column: 'needs_you', isArchivedDone: false, isSnoozed: false }
  }
  if (item.status === 'working') {
    return { column: 'in_progress', isArchivedDone: false, isSnoozed: false }
  }
  return { column: 'queued', isArchivedDone: false, isSnoozed: false }
}

/** Strict `.filter(Boolean)` zero-noise deliverable badge derivation: never emits 0-count entries. */
export function deriveKanbanCardDeliverables(
  links: readonly BotItemLinkView[]
): ProjectKanbanDeliverable[] {
  const deduped = botItemLinksOnePerChain(links)
  const prRefs = new Map<string, string | undefined>()
  let workerCount = 0
  let fileCount = 0

  for (const link of deduped) {
    if (link.kind === 'dispatch') {
      workerCount += 1
      if (link.pr?.shown) {
        prRefs.set(link.pr.ref.toLowerCase(), link.pr.url)
      }
    } else if (link.kind === 'pr') {
      const key = link.ref.toLowerCase()
      const url = link.pr?.shown ? link.pr.url : undefined
      if (url || !prRefs.has(key)) {
        prRefs.set(key, url)
      }
    } else if (link.kind === 'file') {
      fileCount += 1
    }
  }

  const prCount = prRefs.size
  const firstPrUrl = prRefs.values().next().value
  const candidates: (ProjectKanbanDeliverable | null)[] = [
    prCount > 0
      ? {
          kind: 'pr',
          count: prCount,
          label: prCount === 1 ? '1 PR' : `${prCount} PRs`,
          ...(firstPrUrl ? { url: firstPrUrl } : {})
        }
      : null,
    workerCount > 0
      ? {
          kind: 'workers',
          count: workerCount,
          label: workerCount === 1 ? '1 Worker' : `${workerCount} Workers`
        }
      : null,
    fileCount > 0
      ? {
          kind: 'files',
          count: fileCount,
          label: fileCount === 1 ? '1 File' : `${fileCount} Files`
        }
      : null
  ]
  return candidates.filter((entry): entry is ProjectKanbanDeliverable => Boolean(entry))
}

export function deriveKanbanCardProgress(
  item: Pick<BotItem, 'status' | 'links'>,
  orchestrationSteps?: { completed: number; total: number } | null
): ProjectKanbanMilestoneProgress {
  if (orchestrationSteps && orchestrationSteps.total > 0) {
    const total = Math.max(1, Math.min(orchestrationSteps.total, 8))
    const ratio = orchestrationSteps.completed / orchestrationSteps.total
    const completed =
      item.status === 'done' ? total : Math.max(0, Math.min(total, Math.round(ratio * total)))
    return { completed, total, source: 'orchestration' }
  }

  const workers = botItemLinksOnePerChain(item.links).filter((link) => link.kind === 'dispatch')
  if (workers.length > 0) {
    const total = Math.min(workers.length + 1, 8)
    if (item.status === 'done') {
      return { completed: total, total, source: 'workers' }
    }
    const completedWorkers = workers.filter((worker) => worker.state === 'completed').length
    const completed = Math.max(0, Math.min(total - 1, completedWorkers))
    return { completed, total, source: 'workers' }
  }

  switch (item.status) {
    case 'done':
      return { completed: 4, total: 4, source: 'lifecycle' }
    case 'needs_you':
      return { completed: 3, total: 4, source: 'lifecycle' }
    case 'working':
    case 'waiting':
      return { completed: 2, total: 4, source: 'lifecycle' }
    case 'planned':
    case 'canceled':
      return { completed: 1, total: 4, source: 'lifecycle' }
  }
}

export function deriveKanbanCardSummary(item: BotItem): string | null {
  if (item.status === 'needs_you' && item.question) {
    const firstDecision = item.question.decisions?.[0]?.question?.trim()
    if (firstDecision) {
      return firstDecision
    }
    const gist = item.question.gist?.trim()
    if (gist) {
      return gist
    }
  }
  if (item.status === 'waiting' && item.wait?.text?.trim()) {
    return item.wait.text.trim()
  }
  if (item.status === 'done' && item.closeNote?.trim()) {
    return item.closeNote.trim()
  }
  const activeWorker = botItemLinksOnePerChain(item.links).find(
    (link) => link.kind === 'dispatch' && link.state === 'working' && link.title
  )
  if (activeWorker && activeWorker.kind === 'dispatch' && activeWorker.title) {
    return activeWorker.title
  }
  if (item.description?.trim()) {
    const firstLine = item.description
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0)
    return firstLine ?? null
  }
  return null
}

export function compareKanbanCards(a: ProjectKanbanCard, b: ProjectKanbanCard): number {
  if (a.column === 'needs_you' && b.column === 'needs_you') {
    if (a.elapsedSinceAt !== b.elapsedSinceAt) {
      return a.elapsedSinceAt - b.elapsedSinceAt
    }
    return a.number - b.number
  }
  if (a.column === 'recent_done' && b.column === 'recent_done') {
    const aClosed = a.item.closedAt ?? a.item.updatedAt
    const bClosed = b.item.closedAt ?? b.item.updatedAt
    if (aClosed !== bClosed) {
      return bClosed - aClosed
    }
    return b.number - a.number
  }
  if (a.item.lastActivityAt !== b.item.lastActivityAt) {
    return b.item.lastActivityAt - a.item.lastActivityAt
  }
  return b.number - a.number
}
