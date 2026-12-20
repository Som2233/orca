import {
  PROJECT_KANBAN_COLUMN_IDS,
  PROJECT_KANBAN_INDEPENDENT_LANE_ID,
  type ProjectKanbanBot,
  type ProjectKanbanCard,
  type ProjectKanbanColumnId,
  type ProjectKanbanGroupMode,
  type ProjectKanbanOverview,
  type ProjectKanbanProject
} from './project-kanban-types'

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

export type ProjectKanbanSwimlane = {
  id: string
  kind: 'project' | 'independent' | 'bot'
  title: string
  project: ProjectKanbanProject | null
  bot: ProjectKanbanBot | null
  columns: Record<ProjectKanbanColumnId, ProjectKanbanCard[]>
  totalCount: number
  needsYouCount: number
  inProgressCount: number
}

export type ProjectKanbanBoardProjection = {
  lanes: ProjectKanbanSwimlane[]
  idleBots: ProjectKanbanBot[]
  visibleCardCount: number
  columnCounts: Record<ProjectKanbanColumnId, number>
}

function emptyColumns(): Record<ProjectKanbanColumnId, ProjectKanbanCard[]> {
  return {
    needs_you: [],
    in_progress: [],
    queued: [],
    recent_done: []
  }
}

function bucketColumns(
  cards: readonly ProjectKanbanCard[]
): Record<ProjectKanbanColumnId, ProjectKanbanCard[]> {
  const columns = emptyColumns()
  for (const card of cards) {
    columns[card.column].push(card)
  }
  for (const columnId of PROJECT_KANBAN_COLUMN_IDS) {
    columns[columnId].sort(compareKanbanCards)
  }
  return columns
}

function sortSwimlanes(a: ProjectKanbanSwimlane, b: ProjectKanbanSwimlane): number {
  if (a.needsYouCount !== b.needsYouCount) {
    return b.needsYouCount - a.needsYouCount
  }
  if (a.inProgressCount !== b.inProgressCount) {
    return b.inProgressCount - a.inProgressCount
  }
  if (a.totalCount !== b.totalCount) {
    return b.totalCount - a.totalCount
  }
  return a.title.localeCompare(b.title)
}

export function buildKanbanSwimlanes(
  overview: Pick<ProjectKanbanOverview, 'projects' | 'bots' | 'cards'>,
  options: {
    groupBy: ProjectKanbanGroupMode
    searchQuery?: string
    hiddenCardUids?: ReadonlySet<string>
  }
): ProjectKanbanBoardProjection {
  const query = options.searchQuery?.trim().toLowerCase() ?? ''
  const botById = new Map(overview.bots.map((bot) => [bot.id, bot]))
  const projectById = new Map(overview.projects.map((project) => [project.id, project]))

  const filteredCards = overview.cards.filter((card) => {
    if (options.hiddenCardUids?.has(card.uid)) {
      return false
    }
    if (!query) {
      return true
    }
    const botName = botById.get(card.ownerBotId)?.name.toLowerCase() ?? ''
    const projectName = card.effectiveProjectId
      ? (projectById.get(card.effectiveProjectId)?.name.toLowerCase() ?? '')
      : ''
    return (
      card.title.toLowerCase().includes(query) ||
      (card.summary?.toLowerCase().includes(query) ?? false) ||
      `#${card.number}`.includes(query) ||
      botName.includes(query) ||
      projectName.includes(query)
    )
  })

  const columnCounts: Record<ProjectKanbanColumnId, number> = {
    needs_you: 0,
    in_progress: 0,
    queued: 0,
    recent_done: 0
  }
  for (const card of filteredCards) {
    columnCounts[card.column] += 1
  }

  if (options.groupBy === 'bot') {
    const cardsByBot = new Map<string, ProjectKanbanCard[]>()
    for (const card of filteredCards) {
      const bucket = cardsByBot.get(card.ownerBotId) ?? []
      bucket.push(card)
      cardsByBot.set(card.ownerBotId, bucket)
    }

    const activeLanes: ProjectKanbanSwimlane[] = []
    const idleBots: ProjectKanbanBot[] = []

    for (const bot of overview.bots) {
      const botCards = cardsByBot.get(bot.id) ?? []
      if (botCards.length === 0) {
        idleBots.push(bot)
        continue
      }
      const columns = bucketColumns(botCards)
      activeLanes.push({
        id: `bot:${bot.id}`,
        kind: 'bot',
        title: bot.name,
        project: bot.projectId ? (projectById.get(bot.projectId) ?? null) : null,
        bot,
        columns,
        totalCount: botCards.length,
        needsYouCount: columns.needs_you.length,
        inProgressCount: columns.in_progress.length
      })
    }

    for (const [botId, botCards] of cardsByBot.entries()) {
      if (botById.has(botId) || botCards.length === 0) {
        continue
      }
      const columns = bucketColumns(botCards)
      activeLanes.push({
        id: `bot:${botId}`,
        kind: 'bot',
        title: botCards[0]?.item.owner.name ?? botId,
        project: null,
        bot: null,
        columns,
        totalCount: botCards.length,
        needsYouCount: columns.needs_you.length,
        inProgressCount: columns.in_progress.length
      })
    }

    activeLanes.sort(sortSwimlanes)
    return {
      lanes: activeLanes,
      idleBots,
      visibleCardCount: filteredCards.length,
      columnCounts
    }
  }

  const cardsByProject = new Map<string, ProjectKanbanCard[]>()
  const independentCards: ProjectKanbanCard[] = []
  for (const card of filteredCards) {
    if (card.effectiveProjectId && projectById.has(card.effectiveProjectId)) {
      const bucket = cardsByProject.get(card.effectiveProjectId) ?? []
      bucket.push(card)
      cardsByProject.set(card.effectiveProjectId, bucket)
    } else {
      independentCards.push(card)
    }
  }

  const projectLanes: ProjectKanbanSwimlane[] = []
  for (const project of overview.projects) {
    const projectCards = cardsByProject.get(project.id) ?? []
    if (query && projectCards.length === 0 && !project.name.toLowerCase().includes(query)) {
      continue
    }
    const columns = bucketColumns(projectCards)
    projectLanes.push({
      id: project.id,
      kind: 'project',
      title: project.name,
      project,
      bot: null,
      columns,
      totalCount: projectCards.length,
      needsYouCount: columns.needs_you.length,
      inProgressCount: columns.in_progress.length
    })
  }

  projectLanes.sort(sortSwimlanes)
  if (independentCards.length > 0 || !query) {
    const independentColumns = bucketColumns(independentCards)
    projectLanes.push({
      id: PROJECT_KANBAN_INDEPENDENT_LANE_ID,
      kind: 'independent',
      title: 'Independent Short-Term Tasks',
      project: null,
      bot: null,
      columns: independentColumns,
      totalCount: independentCards.length,
      needsYouCount: independentColumns.needs_you.length,
      inProgressCount: independentColumns.in_progress.length
    })
  }

  return {
    lanes: projectLanes,
    idleBots: [],
    visibleCardCount: filteredCards.length,
    columnCounts
  }
}
