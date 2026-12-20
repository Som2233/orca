import { randomBytes } from 'node:crypto'
import { cp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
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
  isPathContainedInCanonicalRoot,
  MAX_PIPELINE_SKILL_FILE_BYTES,
  PIPELINE_SKILL_FILE_NAME,
  resolvePipelinePackageDir,
  resolvePipelineSkillFilePath,
  type ResolvedPipelineLibraryRoots
} from './pipeline-library-paths'
import {
  assertSafeExistingPackageDir,
  assertTreeContainsNoSymlinks,
  ensureSafeDirectory,
  ensureSafeStateRoot,
  errnoCode,
  lstatOrNull,
  readPipelineSkillFileSafely,
  rejectIfSymlink,
  resolveSafeStateRootForRead
} from './pipeline-library-fs-guards'

export { ensureSafeDirectory, ensureSafeStateRoot, resolveSafeStateRootForRead }

export async function pipelinePathExists(targetPath: string): Promise<boolean> {
  const stats = await lstatOrNull(targetPath)
  if (!stats) {
    return false
  }
  rejectIfSymlink(targetPath, stats)
  return true
}

export async function pipelinePackageExistsSafely(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string
): Promise<boolean> {
  return (await assertSafeExistingPackageDir(roots, state, slug)) !== null
}

export async function removePipelineDirectorySafely(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string
): Promise<boolean> {
  const verified = await assertSafeExistingPackageDir(roots, state, slug)
  if (!verified) {
    return false
  }
  await rm(verified.directoryPath, { recursive: true, force: true })
  return true
}

export type MovePipelineDirectoryOptions = {
  renameFn?: (source: string, target: string) => Promise<void>
}

export async function movePipelineDirectorySafely(
  sourceDir: string,
  targetDir: string,
  options: MovePipelineDirectoryOptions = {}
): Promise<void> {
  const renameFn = options.renameFn ?? renameSkillPathWithWindowsRetry
  const resolvedSource = resolve(sourceDir)
  const resolvedTarget = resolve(targetDir)
  const sourceParent = dirname(resolvedSource)
  const targetParent = dirname(resolvedTarget)

  const sourceParentStats = await lstatOrNull(sourceParent)
  if (!sourceParentStats) {
    throw new Error(`Source parent directory "${sourceParent}" does not exist.`)
  }
  rejectIfSymlink(sourceParent, sourceParentStats)
  if (!sourceParentStats.isDirectory()) {
    throw new Error(`Source parent "${sourceParent}" is not a directory.`)
  }
  const canonicalSourceParent = await realpath(sourceParent)
  await assertTreeContainsNoSymlinks(resolvedSource, canonicalSourceParent)

  const canonicalTargetParent = await ensureSafeDirectory(targetParent)
  const existingTargetStats = await lstatOrNull(resolvedTarget)
  if (existingTargetStats) {
    rejectIfSymlink(resolvedTarget, existingTargetStats)
    throw new Error(`Target pipeline directory "${resolvedTarget}" already exists.`)
  }

  try {
    await renameFn(resolvedSource, resolvedTarget)
  } catch (error) {
    if (errnoCode(error) !== 'EXDEV') {
      throw error
    }
    const tempName = `.tmp-${basename(resolvedTarget)}-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
    const tempDir = join(targetParent, tempName)
    const tempExisting = await lstatOrNull(tempDir)
    if (tempExisting) {
      rejectIfSymlink(tempDir, tempExisting)
      throw new Error(`Temporary staging path "${tempDir}" already exists.`)
    }
    try {
      await cp(resolvedSource, tempDir, { recursive: true })
      const tempStats = await lstatOrNull(tempDir)
      if (!tempStats) {
        throw new Error(`Staged copy "${tempDir}" vanished before publish.`)
      }
      rejectIfSymlink(tempDir, tempStats)
      const canonicalTempDir = await realpath(tempDir)
      if (
        !isPathContainedInCanonicalRoot(canonicalTargetParent, canonicalTempDir, {
          allowEqual: false
        })
      ) {
        throw new Error(`Staged copy "${tempDir}" escaped target root.`)
      }
      await renameSkillPathWithWindowsRetry(tempDir, resolvedTarget)
    } catch (copyOrRenameError) {
      const cleanupStats = await lstatOrNull(tempDir).catch(() => null)
      if (cleanupStats && !cleanupStats.isSymbolicLink()) {
        const canonicalCleanup = await realpath(tempDir).catch(() => null)
        if (
          canonicalCleanup &&
          isPathContainedInCanonicalRoot(canonicalTargetParent, canonicalCleanup, {
            allowEqual: false
          })
        ) {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      throw copyOrRenameError
    }
    await rm(resolvedSource, { recursive: true, force: true })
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
  const verified = await assertSafeExistingPackageDir(roots, state, safeSlug)
  if (!verified) {
    return null
  }
  const skillFilePath = join(verified.directoryPath, PIPELINE_SKILL_FILE_NAME)
  const loaded = await readPipelineSkillFileSafely(skillFilePath, verified.canonicalDir)
  if (!loaded) {
    return null
  }
  const doc = parsePipelineSkillMarkdown(
    loaded.rawMarkdown,
    safeSlug,
    loaded.stats.mtime.toISOString()
  )
  return toPipelineEntry(
    safeSlug,
    state,
    verified.directoryPath,
    skillFilePath,
    loaded.rawMarkdown,
    doc
  )
}

export async function scanPipelineState(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState
): Promise<PipelineEntry[]> {
  const canonicalStateRoot = await resolveSafeStateRootForRead(roots, state)
  if (!canonicalStateRoot) {
    return []
  }
  let dirEntries
  try {
    dirEntries = await readdir(canonicalStateRoot, { withFileTypes: true })
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return []
    }
    throw error
  }

  const entries: PipelineEntry[] = []
  for (const dirEntry of dirEntries) {
    if (
      dirEntry.isSymbolicLink() ||
      !dirEntry.isDirectory() ||
      !isValidPipelineSlug(dirEntry.name)
    ) {
      continue
    }
    try {
      const entry = await readPipelineEntry(roots, state, dirEntry.name)
      if (entry) {
        entries.push(entry)
      }
    } catch {
      // Skip unreadable/corrupt/oversized/symlink-escaped entries during listing so one bad item never breaks the library.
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
  const canonicalStateRoot = await ensureSafeStateRoot(roots, state)
  const directoryPath = resolvePipelinePackageDir(roots, state, safeSlug)
  const canonicalDir = await ensureSafeDirectory(directoryPath, canonicalStateRoot)
  if (!isPathContainedInCanonicalRoot(canonicalStateRoot, canonicalDir, { allowEqual: false })) {
    throw new Error(`Pipeline directory "${directoryPath}" escaped state root.`)
  }
  const skillFilePath = resolvePipelineSkillFilePath(roots, state, safeSlug)
  const existingFileStats = await lstatOrNull(skillFilePath)
  if (existingFileStats) {
    rejectIfSymlink(skillFilePath, existingFileStats)
    if (!existingFileStats.isFile()) {
      throw new Error(`Pipeline skill path "${skillFilePath}" is not a regular file.`)
    }
    const canonicalSkillFile = await realpath(skillFilePath)
    if (!isPathContainedInCanonicalRoot(canonicalDir, canonicalSkillFile, { allowEqual: false })) {
      throw new Error(`Pipeline skill file "${skillFilePath}" escaped package directory.`)
    }
  }
  const rawMarkdown = serializePipelineSkillMarkdown(doc)
  if (Buffer.byteLength(rawMarkdown, 'utf8') > MAX_PIPELINE_SKILL_FILE_BYTES) {
    throw new Error(
      `Pipeline skill document exceeds maximum size of ${MAX_PIPELINE_SKILL_FILE_BYTES} bytes.`
    )
  }
  await writeFile(skillFilePath, rawMarkdown, 'utf8')
  return toPipelineEntry(safeSlug, state, directoryPath, skillFilePath, rawMarkdown, doc)
}
