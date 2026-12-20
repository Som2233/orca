import type { ExecutionHostId } from '../execution-host/execution-host'
import type { BotItem } from '../bots/bot-items'
import type { BotAgent } from '../bot-types'

export const PROJECT_KANBAN_COLUMN_IDS = [
  'needs_you',
  'in_progress',
  'queued',
  'recent_done'
] as const

export type ProjectKanbanColumnId = (typeof PROJECT_KANBAN_COLUMN_IDS)[number]

export type ProjectKanbanGroupMode = 'project' | 'bot'

export const PROJECT_KANBAN_INDEPENDENT_LANE_ID = '__independent__'

export type ProjectKanbanDeliverableKind = 'pr' | 'workers' | 'files'

export type ProjectKanbanDeliverable = {
  kind: ProjectKanbanDeliverableKind
  count: number
  label: string
  /** Optional URL or ref for quick navigation (e.g. first open PR). */
  url?: string
}

export type ProjectKanbanMilestoneProgress = {
  completed: number
  total: number
  source: 'orchestration' | 'workers' | 'lifecycle'
}

export type ProjectKanbanProject = {
  id: string
  name: string
  kind: 'git' | 'folder'
  rootPath: string | null
  badgeColor: string
  hasProjectMd: boolean
  projectMdPath: string | null
  projectMdExcerpt: string | null
  instructionsPath: string | null
  activeAutomationCount: number
  boundBotIds: string[]
}

export type ProjectKanbanBot = {
  id: string
  hostId: ExecutionHostId
  name: string
  avatar: string | null
  avatarColor: string | null
  avatarOutfit: string | null
  avatarRevision?: number
  agent: BotAgent
  projectId: string | null
  paused: boolean
  folderWorkspaceId: string
  chatSessionId: string | null
}

export type ProjectKanbanCard = {
  uid: string
  number: number
  title: string
  summary: string | null
  column: ProjectKanbanColumnId
  isArchivedDone: boolean
  isSnoozed: boolean
  effectiveProjectId: string | null
  explicitProjectId: string | null
  ownerBotId: string
  collaboratorBotIds: string[]
  progress: ProjectKanbanMilestoneProgress
  deliverables: ProjectKanbanDeliverable[]
  elapsedSinceAt: number
  item: BotItem
}

export type ProjectKanbanSummary = {
  needsYouCount: number
  inProgressCount: number
  queuedCount: number
  recentDoneCount: number
  archivedDoneCount: number
}

export type ProjectKanbanOverview = {
  generatedAt: number
  includeArchivedDone: boolean
  projects: ProjectKanbanProject[]
  bots: ProjectKanbanBot[]
  cards: ProjectKanbanCard[]
  summary: ProjectKanbanSummary
}

export type ProjectKanbanDirectoryProbe = {
  path: string
  exists: boolean
  isDirectory: boolean
  displayName: string
  hasGit: boolean
  detectedKind: 'git' | 'folder'
  hasProjectMd: boolean
}

export type ProjectKanbanCreateProjectInput = {
  directoryPath: string
  displayName: string
  initGit?: boolean
  createProjectMd?: boolean
  bindBotId?: string | null
}

export type ProjectKanbanCreateProjectResult = {
  projectId: string
  repoId: string
  displayName: string
  rootPath: string
  kind: 'git' | 'folder'
  hasProjectMd: boolean
  projectMdPath: string | null
  createdProjectMd: boolean
  boundBotId: string | null
}

export type ProjectKanbanProjectMdDocument = {
  projectId: string
  rootPath: string | null
  relativePath: string
  filePath: string | null
  exists: boolean
  content: string
  maxBytes: number
  truncated: boolean
  totalBytes: number
}
