import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { ProjectKanbanProjectMdDocument } from '../../shared/project-kanban/project-kanban-types'
import type { Repo } from '../../shared/repository/repo-types'
import { isCanonicalPathContained } from '../runtime/workspaces/task-folder/task-folder-symlink'
import { decodeUtf8BoundedSlice, validateContainedProjectFilePath } from './project-md-safe-io'

export const MAX_PROJECT_MD_BYTES = 32_768
export const DEFAULT_PROJECT_MD_FILENAME = 'PROJECT.md'

export const PROJECT_MD_EXCERPT_MAX_CHARS = 240

export function buildProjectMdTemplate(displayName: string): string {
  const safeName = displayName.trim() || 'Project'
  return [
    `# ${safeName}`,
    '',
    '## Goals',
    '- Define the core outcomes and scope for this project.',
    '',
    '## Guidelines',
    '- Document key workflows, quality bars, and constraints for collaborators and bots.',
    '',
    '## Key Decisions',
    '- Record durable architectural or operational decisions here.',
    ''
  ].join('\n')
}

export function resolvePrimaryLocalProjectRoot(
  project: Project,
  reposById: ReadonlyMap<string, Repo>,
  hostSetups: readonly ProjectHostSetup[] = []
): string | null {
  for (const member of project.members ?? []) {
    if (member.repoId) {
      const repo = reposById.get(member.repoId)
      if (repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
        return repo.path
      }
    }
    if (
      member.sourcePath &&
      (!member.sourceHostId || member.sourceHostId === LOCAL_EXECUTION_HOST_ID)
    ) {
      return member.sourcePath
    }
  }
  for (const repoId of project.sourceRepoIds ?? []) {
    const repo = reposById.get(repoId)
    if (repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      return repo.path
    }
  }
  for (const setup of hostSetups) {
    if (setup.projectId === project.id && setup.hostId === LOCAL_EXECUTION_HOST_ID && setup.path) {
      return setup.path
    }
  }
  return null
}

export function resolveProjectInstructionsRelativePath(
  configuredPath: string | null | undefined
): string {
  const trimmed = configuredPath?.trim()
  return trimmed && !path.isAbsolute(trimmed) ? trimmed : DEFAULT_PROJECT_MD_FILENAME
}

type BoundedProjectFileRead = {
  filePath: string
  content: string
  truncated: boolean
  totalBytes: number
}

async function readOpenedBoundedProjectFile(
  canonicalFilePath: string
): Promise<BoundedProjectFileRead | null> {
  const fh = await fs.open(canonicalFilePath, 'r').catch(() => null)
  if (!fh) {
    return null
  }
  try {
    const stat = await fh.stat()
    if (!stat.isFile()) {
      return null
    }
    const totalBytes = stat.size
    const truncated = totalBytes > MAX_PROJECT_MD_BYTES
    const bytesToRead = Math.min(totalBytes, MAX_PROJECT_MD_BYTES)
    let content = ''
    if (bytesToRead > 0) {
      const buffer = Buffer.allocUnsafe(bytesToRead)
      const { bytesRead } = await fh.read(buffer, 0, bytesToRead, 0)
      content = decodeUtf8BoundedSlice(buffer, bytesRead)
    }
    return { filePath: canonicalFilePath, content, truncated, totalBytes }
  } catch {
    return null
  } finally {
    await fh.close().catch(() => undefined)
  }
}

/** Reads a project-relative markdown/instructions file with symlink & containment guards, bounded to 32 KB. */
export async function readBoundedProjectContextFile(
  primaryRootPath: string,
  relativePath: string
): Promise<{ filePath: string; content: string } | null> {
  const trimmed = relativePath.trim()
  if (!trimmed || path.isAbsolute(trimmed)) {
    return null
  }
  const canonicalRoot = await fs.realpath(primaryRootPath).catch(() => null)
  if (!canonicalRoot) {
    return null
  }
  const validated = await validateContainedProjectFilePath(canonicalRoot, trimmed)
  if (!validated.ok || !validated.exists || !validated.canonicalFilePath) {
    return null
  }
  const read = await readOpenedBoundedProjectFile(validated.canonicalFilePath)
  if (!read) {
    return null
  }
  const text = read.content.trim()
  return text.length > 0 ? { filePath: read.filePath, content: text } : null
}

export function extractProjectMdExcerpt(content: string): string | null {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
  const joined = lines.join(' ').replace(/\s+/g, ' ').trim()
  if (!joined) {
    return null
  }
  if (joined.length <= PROJECT_KANBAN_EXCERPT_LIMIT()) {
    return joined
  }
  return `${joined.slice(0, PROJECT_KANBAN_EXCERPT_LIMIT() - 1).trimEnd()}…`
}

function PROJECT_KANBAN_EXCERPT_LIMIT(): number {
  return PROJECT_MD_EXCERPT_MAX_CHARS
}

export type ProjectMdMetadata = {
  hasProjectMd: boolean
  projectMdPath: string | null
  projectMdExcerpt: string | null
  relativePath: string
}

export async function inspectProjectMdMetadata(
  primaryRootPath: string | null,
  configuredInstructionsPath?: string | null
): Promise<ProjectMdMetadata> {
  const relativePath = resolveProjectInstructionsRelativePath(configuredInstructionsPath)
  if (!primaryRootPath) {
    return {
      hasProjectMd: false,
      projectMdPath: null,
      projectMdExcerpt: null,
      relativePath
    }
  }
  const read = await readBoundedProjectContextFile(primaryRootPath, relativePath)
  if (!read) {
    const canonicalRoot = await fs.realpath(primaryRootPath).catch(() => null)
    const validated = canonicalRoot
      ? await validateContainedProjectFilePath(canonicalRoot, relativePath)
      : null
    return {
      hasProjectMd: false,
      projectMdPath: validated?.ok ? validated.targetPath : null,
      projectMdExcerpt: null,
      relativePath
    }
  }
  return {
    hasProjectMd: true,
    projectMdPath: read.filePath,
    projectMdExcerpt: extractProjectMdExcerpt(read.content),
    relativePath
  }
}

function emptyProjectMdDocument(
  projectId: string,
  rootPath: string | null,
  relativePath: string,
  filePath: string | null
): ProjectKanbanProjectMdDocument {
  return {
    projectId,
    rootPath,
    relativePath,
    filePath,
    exists: false,
    content: '',
    maxBytes: MAX_PROJECT_MD_BYTES,
    truncated: false,
    totalBytes: 0
  }
}

export async function readProjectMdDocument(
  projectId: string,
  primaryRootPath: string | null,
  configuredInstructionsPath?: string | null
): Promise<ProjectKanbanProjectMdDocument> {
  const relativePath = resolveProjectInstructionsRelativePath(configuredInstructionsPath)
  if (!primaryRootPath) {
    return emptyProjectMdDocument(projectId, null, relativePath, null)
  }
  const canonicalRoot = await fs.realpath(primaryRootPath).catch(() => null)
  if (!canonicalRoot) {
    return emptyProjectMdDocument(projectId, primaryRootPath, relativePath, null)
  }
  const validated = await validateContainedProjectFilePath(canonicalRoot, relativePath)
  if (!validated.ok) {
    return emptyProjectMdDocument(projectId, primaryRootPath, relativePath, null)
  }
  if (!validated.exists || !validated.canonicalFilePath) {
    return emptyProjectMdDocument(projectId, primaryRootPath, relativePath, validated.targetPath)
  }
  const read = await readOpenedBoundedProjectFile(validated.canonicalFilePath)
  if (!read) {
    return emptyProjectMdDocument(projectId, primaryRootPath, relativePath, null)
  }
  return {
    projectId,
    rootPath: primaryRootPath,
    relativePath,
    filePath: read.filePath,
    exists: true,
    content: read.content,
    maxBytes: MAX_PROJECT_MD_BYTES,
    truncated: read.truncated,
    totalBytes: read.totalBytes
  }
}

export async function writeProjectMdDocument(
  primaryRootPath: string,
  content: string,
  configuredInstructionsPath?: string | null
): Promise<{ filePath: string; relativePath: string }> {
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_PROJECT_MD_BYTES) {
    throw new Error(`Project context file exceeds the ${MAX_PROJECT_MD_BYTES} byte limit.`)
  }
  const relativePath = resolveProjectInstructionsRelativePath(configuredInstructionsPath)
  const canonicalRoot = await fs.realpath(primaryRootPath)
  const validated = await validateContainedProjectFilePath(canonicalRoot, relativePath)
  if (!validated.ok) {
    if (validated.reason === 'outside_root') {
      throw new Error('Project context path must remain inside the project root.')
    }
    if (
      validated.reason === 'symlink' ||
      validated.reason === 'not_file' ||
      validated.reason === 'not_directory'
    ) {
      throw new Error('Refusing to overwrite a non-regular file or symbolic link.')
    }
    throw new Error('Invalid project context path.')
  }
  const { targetPath } = validated
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  const canonicalParent = await fs.realpath(path.dirname(targetPath))
  if (!isCanonicalPathContained(canonicalParent, canonicalRoot)) {
    throw new Error('Project context parent directory escapes the project root.')
  }
  const finalTargetPath = path.join(canonicalParent, path.basename(targetPath))
  const finalStat = await fs.lstat(finalTargetPath).catch(() => null)
  if (finalStat && (finalStat.isSymbolicLink() || !finalStat.isFile())) {
    throw new Error('Refusing to overwrite a non-regular file or symbolic link.')
  }
  await fs.writeFile(finalTargetPath, content, 'utf8')
  return { filePath: finalTargetPath, relativePath }
}

/** Creates `<root>/PROJECT.md` with starter sections only when missing; never overwrites existing files. */
export async function ensureProjectMdTemplate(
  primaryRootPath: string,
  displayName: string
): Promise<{ created: boolean; filePath: string }> {
  const canonicalRoot = await fs.realpath(primaryRootPath)
  const targetPath = path.resolve(canonicalRoot, DEFAULT_PROJECT_MD_FILENAME)
  if (!isCanonicalPathContained(targetPath, canonicalRoot)) {
    throw new Error('PROJECT.md path escaped project root.')
  }
  const stat = await fs.lstat(targetPath).catch(() => null)
  if (stat) {
    return { created: false, filePath: targetPath }
  }
  try {
    await fs.writeFile(targetPath, buildProjectMdTemplate(displayName), {
      encoding: 'utf8',
      flag: 'wx'
    })
    return { created: true, filePath: targetPath }
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      return { created: false, filePath: targetPath }
    }
    throw error
  }
}
