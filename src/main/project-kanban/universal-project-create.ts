import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  ProjectKanbanCreateProjectInput,
  ProjectKanbanCreateProjectResult,
  ProjectKanbanDirectoryProbe
} from '../../shared/project-kanban/project-kanban-types'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  DEFAULT_PROJECT_MD_FILENAME,
  ensureProjectMdTemplate,
  inspectProjectMdMetadata
} from './project-md'

async function hasRealGitMarker(dirPath: string): Promise<boolean> {
  const stat = await fs.lstat(path.join(dirPath, '.git')).catch(() => null)
  return Boolean(stat && !stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile()))
}

export async function probeUniversalProjectDirectory(
  rawPath: string
): Promise<ProjectKanbanDirectoryProbe> {
  const trimmed = rawPath.trim()
  const resolved = path.resolve(trimmed)
  const displayName = path.basename(resolved) || resolved
  const stat = await fs.stat(resolved).catch(() => null)
  if (!stat) {
    return {
      path: resolved,
      exists: false,
      isDirectory: false,
      displayName,
      hasGit: false,
      detectedKind: 'folder',
      hasProjectMd: false
    }
  }
  const isDirectory = stat.isDirectory()
  if (!isDirectory) {
    return {
      path: resolved,
      exists: true,
      isDirectory: false,
      displayName,
      hasGit: false,
      detectedKind: 'folder',
      hasProjectMd: false
    }
  }
  const [hasGit, projectMdStat] = await Promise.all([
    hasRealGitMarker(resolved),
    fs.lstat(path.join(resolved, DEFAULT_PROJECT_MD_FILENAME)).catch(() => null)
  ])
  const hasProjectMd = Boolean(
    projectMdStat && !projectMdStat.isSymbolicLink() && projectMdStat.isFile()
  )
  return {
    path: resolved,
    exists: true,
    isDirectory: true,
    displayName,
    hasGit,
    detectedKind: hasGit ? 'git' : 'folder',
    hasProjectMd
  }
}

export async function createUniversalProject(
  runtime: OrcaRuntimeService,
  input: ProjectKanbanCreateProjectInput
): Promise<ProjectKanbanCreateProjectResult> {
  const rawDir = input.directoryPath.trim()
  const displayName = input.displayName.trim()
  if (!rawDir) {
    throw new Error('Directory path is required.')
  }
  if (!path.isAbsolute(rawDir)) {
    throw new Error('Directory path must be an absolute path.')
  }
  if (!displayName) {
    throw new Error('Display name is required.')
  }

  const targetPath = path.resolve(rawDir)
  const existingStat = await fs.stat(targetPath).catch(() => null)
  let createdDir = false
  if (existingStat) {
    if (!existingStat.isDirectory()) {
      throw new Error(`Path exists and is not a directory: ${targetPath}`)
    }
  } else {
    await fs.mkdir(targetPath, { recursive: true })
    createdDir = true
  }

  let hasGit = await hasRealGitMarker(targetPath)
  const shouldInitGit = !hasGit && input.initGit === true
  if (shouldInitGit) {
    try {
      await gitExecFileAsync(['init'], { cwd: targetPath, hostGit: true })
      await gitExecFileAsync(['commit', '--allow-empty', '-m', 'Initial commit'], {
        cwd: targetPath,
        hostGit: true
      })
      hasGit = true
    } catch (error) {
      const cleanupPath = createdDir ? targetPath : path.join(targetPath, '.git')
      await fs.rm(cleanupPath, { recursive: true, force: true }).catch(() => undefined)
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Failed to initialize Git repository: ${message}`)
    }
  }

  const kind: 'git' | 'folder' = hasGit ? 'git' : 'folder'
  const repo = await runtime.addRepo(targetPath, kind, undefined, displayName)
  if (repo.displayName !== displayName) {
    runtime.updateRepo(repo.id, { displayName })
  }

  const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
  const matchedProject =
    runtime
      .listProjects()
      .find(
        (entry) =>
          entry.sourceRepoIds.includes(repo.id) ||
          entry.members?.some(
            (member) =>
              member.repoId === repo.id ||
              (member.sourcePath &&
                normalizeRuntimePathForComparison(member.sourcePath) === normalizedRepoPath)
          )
      ) ?? null

  const project =
    matchedProject && matchedProject.displayName !== displayName
      ? runtime.updateProject(matchedProject.id, { displayName })
      : matchedProject

  const projectId = project?.id ?? repo.id
  const projectDisplayName = project?.displayName ?? displayName

  let createdProjectMd = false
  if (input.createProjectMd !== false) {
    const ensured = await ensureProjectMdTemplate(repo.path, projectDisplayName)
    createdProjectMd = ensured.created
  }
  const mdMeta = await inspectProjectMdMetadata(repo.path, project?.config?.instructionsPath)

  let boundBotId: string | null = null
  const requestedBotId = input.bindBotId?.trim() || null
  if (requestedBotId && runtime.bots.enabled()) {
    const bot = runtime.bots.list().find((entry) => entry.id === requestedBotId)
    if (!bot) {
      throw new Error(`Bot not found: ${requestedBotId}`)
    }
    await runtime.bots.update(bot.id, { projectId })
    boundBotId = bot.id
  }

  return {
    projectId,
    repoId: repo.id,
    displayName: projectDisplayName,
    rootPath: repo.path,
    kind,
    hasProjectMd: mdMeta.hasProjectMd,
    projectMdPath: mdMeta.projectMdPath,
    createdProjectMd,
    boundBotId
  }
}
