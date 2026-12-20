import type { Stats } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import type { PipelineState } from '../../shared/pipeline-library/pipeline-library-types'
import { assertSafePipelineSlug } from '../../shared/pipeline-library/pipeline-slug'
import {
  isPathContainedInCanonicalRoot,
  MAX_PIPELINE_SKILL_FILE_BYTES,
  resolvePipelinePackageDir,
  rootForPipelineState,
  type ResolvedPipelineLibraryRoots
} from './pipeline-library-paths'

export function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

export async function lstatOrNull(targetPath: string): Promise<Stats | null> {
  try {
    return await lstat(targetPath)
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

export function rejectIfSymlink(targetPath: string, stats: Stats): void {
  if (stats.isSymbolicLink()) {
    throw new Error(`Refusing to follow symbolic link or junction at "${targetPath}".`)
  }
}

async function assertExistingChainNoSymlinks(targetPath: string, stopAt?: string): Promise<void> {
  const resolvedTarget = resolve(targetPath)
  const resolvedStop = stopAt ? resolve(stopAt) : parsePath(resolvedTarget).root
  const segments: string[] = []
  let cursor = resolvedTarget
  while (true) {
    segments.push(cursor)
    if (cursor === resolvedStop) {
      break
    }
    const parent = dirname(cursor)
    if (parent === cursor) {
      break
    }
    cursor = parent
  }
  segments.reverse()
  for (const segment of segments) {
    const stats = await lstatOrNull(segment)
    if (!stats) {
      break
    }
    rejectIfSymlink(segment, stats)
  }
}

/** Walks each path segment down to `dirPath`, rejecting any symlink/junction and verifying `realpath` containment. */
export async function ensureSafeDirectory(
  dirPath: string,
  canonicalBoundaryRoot?: string
): Promise<string> {
  const resolvedDir = resolve(dirPath)
  const boundaryRoot = canonicalBoundaryRoot ? resolve(canonicalBoundaryRoot) : undefined
  const startBase =
    boundaryRoot && isPathContainedInCanonicalRoot(boundaryRoot, resolvedDir, { allowEqual: true })
      ? boundaryRoot
      : parsePath(resolvedDir).root

  const rel = relative(startBase, resolvedDir)
  const parts = rel ? rel.split(sep).filter(Boolean) : []

  let current = startBase
  const baseStats = await lstatOrNull(current)
  if (baseStats) {
    rejectIfSymlink(current, baseStats)
    if (!baseStats.isDirectory()) {
      throw new Error(`Expected directory at "${current}".`)
    }
  }

  for (const part of parts) {
    current = join(current, part)
    const stats = await lstatOrNull(current)
    if (!stats) {
      await mkdir(current)
    } else {
      rejectIfSymlink(current, stats)
      if (!stats.isDirectory()) {
        throw new Error(`Expected directory at "${current}".`)
      }
    }
  }

  const finalStats = await lstatOrNull(resolvedDir)
  if (!finalStats) {
    throw new Error(`Directory "${resolvedDir}" could not be verified.`)
  }
  rejectIfSymlink(resolvedDir, finalStats)
  if (!finalStats.isDirectory()) {
    throw new Error(`Expected directory at "${resolvedDir}".`)
  }
  const canonicalDir = await realpath(resolvedDir)
  if (
    canonicalBoundaryRoot &&
    !isPathContainedInCanonicalRoot(canonicalBoundaryRoot, canonicalDir, { allowEqual: true })
  ) {
    throw new Error(`Resolved directory "${resolvedDir}" escaped canonical boundary.`)
  }
  return canonicalDir
}

/** Inspects a pipeline state root for reads; returns canonical path or null if missing. Rejects symlinks/escapes. */
export async function resolveSafeStateRootForRead(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState
): Promise<string | null> {
  const stateRoot = rootForPipelineState(roots, state)
  const orcaRoot = roots.orcaRootDir
  const underOrcaRoot = isPathContainedInCanonicalRoot(orcaRoot, stateRoot, { allowEqual: true })

  if (underOrcaRoot) {
    const orcaStats = await lstatOrNull(orcaRoot)
    if (!orcaStats) {
      return null
    }
    rejectIfSymlink(orcaRoot, orcaStats)
    if (!orcaStats.isDirectory()) {
      throw new Error(`Pipeline root "${orcaRoot}" is not a directory.`)
    }
    await assertExistingChainNoSymlinks(stateRoot, orcaRoot)
    const stateStats = await lstatOrNull(stateRoot)
    if (!stateStats) {
      return null
    }
    rejectIfSymlink(stateRoot, stateStats)
    if (!stateStats.isDirectory()) {
      throw new Error(`Pipeline state root "${stateRoot}" is not a directory.`)
    }
    const [canonicalOrcaRoot, canonicalStateRoot] = await Promise.all([
      realpath(orcaRoot),
      realpath(stateRoot)
    ])
    if (
      !isPathContainedInCanonicalRoot(canonicalOrcaRoot, canonicalStateRoot, { allowEqual: true })
    ) {
      throw new Error(`Pipeline state root "${stateRoot}" escaped managed root.`)
    }
    return canonicalStateRoot
  }

  const stateStats = await lstatOrNull(stateRoot)
  if (!stateStats) {
    return null
  }
  rejectIfSymlink(stateRoot, stateStats)
  if (!stateStats.isDirectory()) {
    throw new Error(`Pipeline state root "${stateRoot}" is not a directory.`)
  }
  return realpath(stateRoot)
}

/** Ensures a pipeline state root exists safely with symlink/escape guards on every segment. */
export async function ensureSafeStateRoot(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState
): Promise<string> {
  const stateRoot = rootForPipelineState(roots, state)
  const orcaRoot = roots.orcaRootDir
  if (isPathContainedInCanonicalRoot(orcaRoot, stateRoot, { allowEqual: true })) {
    const canonicalOrcaRoot = await ensureSafeDirectory(orcaRoot)
    return ensureSafeDirectory(stateRoot, canonicalOrcaRoot)
  }
  return ensureSafeDirectory(stateRoot)
}

export async function assertTreeContainsNoSymlinks(
  dirPath: string,
  canonicalRoot: string
): Promise<void> {
  const dirStats = await lstatOrNull(dirPath)
  if (!dirStats) {
    throw new Error(`Directory "${dirPath}" does not exist.`)
  }
  rejectIfSymlink(dirPath, dirStats)
  if (!dirStats.isDirectory()) {
    throw new Error(`Expected directory at "${dirPath}".`)
  }
  const canonicalDir = await realpath(dirPath)
  if (!isPathContainedInCanonicalRoot(canonicalRoot, canonicalDir, { allowEqual: true })) {
    throw new Error(`Directory "${dirPath}" escaped canonical root.`)
  }
  const entries = await readdir(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    const childPath = join(dirPath, entry.name)
    const childStats = await lstatOrNull(childPath)
    if (!childStats) {
      continue
    }
    rejectIfSymlink(childPath, childStats)
    const canonicalChild = await realpath(childPath)
    if (!isPathContainedInCanonicalRoot(canonicalRoot, canonicalChild, { allowEqual: false })) {
      throw new Error(`Path "${childPath}" escaped canonical root.`)
    }
    if (childStats.isDirectory()) {
      await assertTreeContainsNoSymlinks(childPath, canonicalRoot)
    }
  }
}

export async function assertSafeExistingPackageDir(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string
): Promise<{ directoryPath: string; canonicalStateRoot: string; canonicalDir: string } | null> {
  const safeSlug = assertSafePipelineSlug(slug)
  const canonicalStateRoot = await resolveSafeStateRootForRead(roots, state)
  if (!canonicalStateRoot) {
    return null
  }
  const directoryPath = resolvePipelinePackageDir(roots, state, safeSlug)
  const dirStats = await lstatOrNull(directoryPath)
  if (!dirStats) {
    return null
  }
  rejectIfSymlink(directoryPath, dirStats)
  if (!dirStats.isDirectory()) {
    throw new Error(`Pipeline package path "${directoryPath}" is not a directory.`)
  }
  const canonicalDir = await realpath(directoryPath)
  if (!isPathContainedInCanonicalRoot(canonicalStateRoot, canonicalDir, { allowEqual: false })) {
    throw new Error(`Pipeline package "${safeSlug}" escaped managed state root.`)
  }
  return { directoryPath, canonicalStateRoot, canonicalDir }
}

/** Reads a pipeline SKILL.md safely with lstat/realpath containment and strict byte-size cap. */
export async function readPipelineSkillFileSafely(
  skillFilePath: string,
  canonicalContainingDir: string
): Promise<{ rawMarkdown: string; stats: Stats } | null> {
  const fileStats = await lstatOrNull(skillFilePath)
  if (!fileStats) {
    return null
  }
  rejectIfSymlink(skillFilePath, fileStats)
  if (!fileStats.isFile()) {
    throw new Error(`Pipeline skill file "${skillFilePath}" is not a regular file.`)
  }
  const canonicalFile = await realpath(skillFilePath)
  if (
    !isPathContainedInCanonicalRoot(canonicalContainingDir, canonicalFile, { allowEqual: false })
  ) {
    throw new Error(`Pipeline skill file "${skillFilePath}" escaped package directory.`)
  }
  if (fileStats.size > MAX_PIPELINE_SKILL_FILE_BYTES) {
    throw new Error(
      `Pipeline skill file "${skillFilePath}" exceeds maximum size of ${MAX_PIPELINE_SKILL_FILE_BYTES} bytes.`
    )
  }
  const rawMarkdown = await readFile(canonicalFile, 'utf8')
  return { rawMarkdown, stats: fileStats }
}
