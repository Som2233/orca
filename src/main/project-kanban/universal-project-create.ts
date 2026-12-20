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

const WINDOWS_DRIVE_ABSOLUTE_RE = /^[a-zA-Z]:[\\/]/
const WINDOWS_UNC_ABSOLUTE_RE = /^\\\\[^\\/.?][^\\/]*\\[^\\/]+/
// oxlint-disable-next-line eslint/no-control-regex -- Intentionally reject ASCII control characters (including NUL) in project paths.
const ILLEGAL_PATH_SEGMENT_CHARS_RE = /[<>:"|?*\x00-\x1f]/
// oxlint-disable-next-line eslint/no-control-regex -- Intentionally reject ASCII control characters (including NUL) in project paths.
const CONTROL_CHAR_RE = /[\x00-\x1f]/
const WINDOWS_RESERVED_DEVICE_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i

/** Validates a universal project directory path before any filesystem or store mutation occurs. */
export function validateUniversalProjectDirectoryPath(
  rawDir: string,
  platform: NodeJS.Platform = process.platform
): void {
  if (!rawDir) {
    throw new Error('Directory path is required.')
  }
  if (rawDir.includes('\0') || CONTROL_CHAR_RE.test(rawDir)) {
    throw new Error('Directory path contains illegal control characters.')
  }
  let remainder: string
  if (platform === 'win32') {
    if (WINDOWS_DRIVE_ABSOLUTE_RE.test(rawDir)) {
      remainder = rawDir.slice(2)
    } else if (WINDOWS_UNC_ABSOLUTE_RE.test(rawDir)) {
      remainder = rawDir.slice(2)
    } else {
      throw new Error(
        'Directory path must be an absolute path with a drive letter or UNC share on Windows.'
      )
    }
  } else {
    if (!path.posix.isAbsolute(rawDir)) {
      throw new Error('Directory path must be an absolute path.')
    }
    remainder = rawDir
  }

  const segments = remainder.split(/[\\/]+/).filter(Boolean)
  for (const segment of segments) {
    if (ILLEGAL_PATH_SEGMENT_CHARS_RE.test(segment)) {
      throw new Error(`Directory path contains illegal characters in segment: ${segment}`)
    }
    const normalized = segment.trimEnd()
    if (WINDOWS_RESERVED_DEVICE_NAME_RE.test(normalized)) {
      throw new Error(`Directory path contains reserved Windows device name: ${segment}`)
    }
  }
}

async function readGitConfigValue(cwd: string, key: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['config', '--get', key], {
      cwd,
      hostGit: true
    })
    const trimmed = stdout.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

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
  validateUniversalProjectDirectoryPath(rawDir)
  if (!displayName) {
    throw new Error('Display name is required.')
  }

  const requestedBotId = input.bindBotId?.trim() || null
  let targetBotId: string | null = null
  if (requestedBotId) {
    if (!runtime.bots.enabled()) {
      throw new Error(`Bot not found: ${requestedBotId}`)
    }
    const bot = runtime.bots.list().find((entry) => entry.id === requestedBotId)
    if (!bot) {
      throw new Error(`Bot not found: ${requestedBotId}`)
    }
    targetBotId = bot.id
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
      const [gitUserName, gitUserEmail] = await Promise.all([
        readGitConfigValue(targetPath, 'user.name'),
        readGitConfigValue(targetPath, 'user.email')
      ])
      const commitArgs: string[] = []
      if (!gitUserName) {
        commitArgs.push('-c', 'user.name=Orca')
      }
      if (!gitUserEmail) {
        commitArgs.push('-c', 'user.email=orca@localhost')
      }
      commitArgs.push('commit', '--allow-empty', '-m', 'Initial commit')
      await gitExecFileAsync(commitArgs, {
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
  if (targetBotId) {
    await runtime.bots.update(targetBotId, { projectId })
    boundBotId = targetBotId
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
