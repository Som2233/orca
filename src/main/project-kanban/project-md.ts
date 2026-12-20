import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { isCanonicalPathContained } from '../runtime/workspaces/task-folder/task-folder-symlink'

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
  const candidatePath = path.resolve(canonicalRoot, trimmed)
  const stat = await fs.lstat(candidatePath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return null
  }
  const canonicalCandidate = await fs.realpath(candidatePath).catch(() => null)
  if (!canonicalCandidate || !isCanonicalPathContained(canonicalCandidate, canonicalRoot)) {
    return null
  }
  const fh = await fs.open(canonicalCandidate, 'r').catch(() => null)
  if (!fh) {
    return null
  }
  try {
    const buffer = Buffer.allocUnsafe(MAX_PROJECT_MD_BYTES)
    const { bytesRead } = await fh.read(buffer, 0, MAX_PROJECT_MD_BYTES, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8').trim()
    return text.length > 0 ? { filePath: canonicalCandidate, content: text } : null
  } catch {
    return null
  } finally {
    await fh.close().catch(() => undefined)
  }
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
    return {
      hasProjectMd: false,
      projectMdPath: path.join(primaryRootPath, relativePath),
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

export async function readProjectMdDocument(
  projectId: string,
  primaryRootPath: string | null,
  configuredInstructionsPath?: string | null
): Promise<{
  projectId: string
  rootPath: string | null
  relativePath: string
  filePath: string | null
  exists: boolean
  content: string
  maxBytes: number
}> {
  const relativePath = resolveProjectInstructionsRelativePath(configuredInstructionsPath)
  if (!primaryRootPath) {
    return {
      projectId,
      rootPath: null,
      relativePath,
      filePath: null,
      exists: false,
      content: '',
      maxBytes: MAX_PROJECT_MD_BYTES
    }
  }
  const canonicalRoot = await fs.realpath(primaryRootPath).catch(() => null)
  const expectedPath = canonicalRoot
    ? path.resolve(canonicalRoot, relativePath)
    : path.resolve(primaryRootPath, relativePath)
  const read = await readBoundedProjectContextFile(primaryRootPath, relativePath)
  if (!read) {
    const stat = await fs.lstat(expectedPath).catch(() => null)
    const existsEmpty = Boolean(stat && !stat.isSymbolicLink() && stat.isFile())
    return {
      projectId,
      rootPath: primaryRootPath,
      relativePath,
      filePath: expectedPath,
      exists: existsEmpty,
      content: '',
      maxBytes: MAX_PROJECT_MD_BYTES
    }
  }
  return {
    projectId,
    rootPath: primaryRootPath,
    relativePath,
    filePath: read.filePath,
    exists: true,
    content: read.content,
    maxBytes: MAX_PROJECT_MD_BYTES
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
  const targetPath = path.resolve(canonicalRoot, relativePath)
  if (!isCanonicalPathContained(targetPath, canonicalRoot)) {
    throw new Error('Project context path must remain inside the project root.')
  }
  const existingStat = await fs.lstat(targetPath).catch(() => null)
  if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
    throw new Error('Refusing to overwrite a non-regular file or symbolic link.')
  }
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  const canonicalParent = await fs.realpath(path.dirname(targetPath))
  if (!isCanonicalPathContained(canonicalParent, canonicalRoot)) {
    throw new Error('Project context parent directory escapes the project root.')
  }
  await fs.writeFile(targetPath, content, 'utf8')
  return { filePath: targetPath, relativePath }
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
