import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  PipelineEntry,
  PipelineState
} from '../../shared/pipeline-library/pipeline-library-types'
import {
  estimatePipelineIndexTokens,
  parsePipelineSkillMarkdown,
  serializePipelineSkillMarkdown,
  type ParsedPipelineSkillDocument
} from '../../shared/pipeline-library/pipeline-frontmatter'
import { detectLocalAbsolutePaths } from '../../shared/pipeline-library/pipeline-path-sanitizer'
import {
  assertSafePipelineSlug,
  isValidPipelineSlug
} from '../../shared/pipeline-library/pipeline-slug'
import { renameSkillPathWithWindowsRetry } from '../skills/filesystem/skill-windows-rename-retry'
import {
  PIPELINE_SKILL_FILE_NAME,
  resolvePipelinePackageDir,
  resolvePipelineSkillFilePath,
  rootForPipelineState,
  type ResolvedPipelineLibraryRoots
} from './pipeline-library-paths'

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

export async function pipelinePathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

export async function movePipelineDirectorySafely(
  sourceDir: string,
  targetDir: string
): Promise<void> {
  try {
    await renameSkillPathWithWindowsRetry(sourceDir, targetDir)
  } catch (error) {
    if (errnoCode(error) !== 'EXDEV') {
      throw error
    }
    await cp(sourceDir, targetDir, { recursive: true })
    await rm(sourceDir, { recursive: true, force: true })
  }
}

export function toPipelineEntry(
  slug: string,
  state: PipelineState,
  directoryPath: string,
  skillFilePath: string,
  rawMarkdown: string,
  doc: ParsedPipelineSkillDocument
): PipelineEntry {
  const estimatedIndexTokens = estimatePipelineIndexTokens(doc.name, doc.description)
  return {
    slug,
    name: doc.name,
    description: doc.description,
    state,
    scope: doc.scope,
    targetBots: doc.targetBots,
    targetProjects: doc.targetProjects,
    slots: doc.slots,
    body: doc.body,
    rawMarkdown,
    skillFilePath,
    directoryPath,
    estimatedIndexTokens,
    activeIndexTokens: state === 'active' ? estimatedIndexTokens : 0,
    detectedLocalPaths: detectLocalAbsolutePaths(doc.body),
    ...(doc.source ? { source: doc.source } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    usageCount: doc.usageCount,
    ...(doc.lastUsedAt ? { lastUsedAt: doc.lastUsedAt } : {}),
    lastStatus: doc.lastStatus
  }
}

export function matchesPipelineQuery(entry: PipelineEntry, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return true
  }
  return [
    entry.slug,
    entry.name,
    entry.description,
    entry.scope,
    entry.source?.title ?? '',
    ...entry.slots.map((slot) => slot.name)
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}

export function sortPipelineEntries(entries: PipelineEntry[]): PipelineEntry[] {
  return entries.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.slug.localeCompare(b.slug)
  )
}

export async function readPipelineEntry(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string
): Promise<PipelineEntry | null> {
  const safeSlug = assertSafePipelineSlug(slug)
  const directoryPath = resolvePipelinePackageDir(roots, state, safeSlug)
  const skillFilePath = join(directoryPath, PIPELINE_SKILL_FILE_NAME)
  try {
    const [rawMarkdown, fileStat] = await Promise.all([
      readFile(skillFilePath, 'utf8'),
      stat(skillFilePath)
    ])
    const doc = parsePipelineSkillMarkdown(rawMarkdown, safeSlug, fileStat.mtime.toISOString())
    return toPipelineEntry(safeSlug, state, directoryPath, skillFilePath, rawMarkdown, doc)
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function scanPipelineState(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState
): Promise<PipelineEntry[]> {
  const rootDir = rootForPipelineState(roots, state)
  let dirEntries
  try {
    dirEntries = await readdir(rootDir, { withFileTypes: true })
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return []
    }
    throw error
  }

  const entries: PipelineEntry[] = []
  for (const dirEntry of dirEntries) {
    if (!dirEntry.isDirectory() || !isValidPipelineSlug(dirEntry.name)) {
      continue
    }
    const entry = await readPipelineEntry(roots, state, dirEntry.name)
    if (entry) {
      entries.push(entry)
    }
  }
  return sortPipelineEntries(entries)
}

export async function writePipelineEntry(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string,
  doc: ParsedPipelineSkillDocument
): Promise<PipelineEntry> {
  const safeSlug = assertSafePipelineSlug(slug)
  const directoryPath = resolvePipelinePackageDir(roots, state, safeSlug)
  const skillFilePath = resolvePipelineSkillFilePath(roots, state, safeSlug)
  await mkdir(directoryPath, { recursive: true })
  const rawMarkdown = serializePipelineSkillMarkdown(doc)
  await writeFile(skillFilePath, rawMarkdown, 'utf8')
  return toPipelineEntry(safeSlug, state, directoryPath, skillFilePath, rawMarkdown, doc)
}
