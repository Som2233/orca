import { randomBytes } from 'node:crypto'
import { cp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isValidPipelineSlug } from '../../shared/pipeline-library/pipeline-slug'
import { renameSkillPathWithWindowsRetry } from '../skills/filesystem/skill-windows-rename-retry'
import { ensureSafeDirectory, lstatOrNull } from './pipeline-library-fs-guards'
import {
  isPathContainedInCanonicalRoot,
  MAX_PIPELINE_SKILL_FILE_BYTES,
  PIPELINE_SKILL_FILE_NAME
} from './pipeline-library-paths'

const MANAGED_PIPELINES_MANIFEST_NAME = '.orca-managed-pipelines.json'
export const MANAGED_PIPELINES_MANIFEST_VERSION = 1

export type ManagedPipelinesManifest = {
  version: 1
  dirs: Record<string, string[]>
}

export async function readManagedManifest(
  botHomeDir: string,
  canonicalHome: string
): Promise<ManagedPipelinesManifest> {
  const manifestPath = join(botHomeDir, MANAGED_PIPELINES_MANIFEST_NAME)
  const stats = await lstatOrNull(manifestPath)
  if (
    !stats ||
    stats.isSymbolicLink() ||
    !stats.isFile() ||
    stats.size > MAX_PIPELINE_SKILL_FILE_BYTES
  ) {
    return { version: MANAGED_PIPELINES_MANIFEST_VERSION, dirs: {} }
  }
  const canonicalManifest = await realpath(manifestPath).catch(() => null)
  if (
    !canonicalManifest ||
    !isPathContainedInCanonicalRoot(canonicalHome, canonicalManifest, { allowEqual: false })
  ) {
    return { version: MANAGED_PIPELINES_MANIFEST_VERSION, dirs: {} }
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(canonicalManifest, 'utf8'))
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('dirs' in parsed) ||
      typeof parsed.dirs !== 'object' ||
      parsed.dirs === null
    ) {
      return { version: MANAGED_PIPELINES_MANIFEST_VERSION, dirs: {} }
    }
    const dirs: Record<string, string[]> = {}
    for (const [dirPath, rawSlugs] of Object.entries(parsed.dirs)) {
      if (!Array.isArray(rawSlugs)) {
        continue
      }
      const validSlugs = rawSlugs.filter(
        (slug): slug is string => typeof slug === 'string' && isValidPipelineSlug(slug)
      )
      if (validSlugs.length > 0) {
        dirs[dirPath] = [...new Set(validSlugs)]
      }
    }
    return { version: MANAGED_PIPELINES_MANIFEST_VERSION, dirs }
  } catch {
    return { version: MANAGED_PIPELINES_MANIFEST_VERSION, dirs: {} }
  }
}

export async function writeManagedManifest(
  botHomeDir: string,
  canonicalHome: string,
  manifest: ManagedPipelinesManifest
): Promise<void> {
  const manifestPath = join(botHomeDir, MANAGED_PIPELINES_MANIFEST_NAME)
  const existing = await lstatOrNull(manifestPath)
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    return
  }
  if (Object.keys(manifest.dirs).length === 0) {
    if (existing) {
      const canonicalExisting = await realpath(manifestPath).catch(() => null)
      if (
        canonicalExisting &&
        isPathContainedInCanonicalRoot(canonicalHome, canonicalExisting, { allowEqual: false })
      ) {
        await rm(manifestPath, { force: true }).catch(() => {})
      }
    }
    return
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

async function isSourcePackageSafe(sourceDir: string): Promise<boolean> {
  const dirStats = await lstatOrNull(sourceDir)
  if (!dirStats || dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
    return false
  }
  const canonicalSource = await realpath(sourceDir).catch(() => null)
  if (!canonicalSource) {
    return false
  }
  const skillStats = await lstatOrNull(join(sourceDir, PIPELINE_SKILL_FILE_NAME))
  if (
    !skillStats ||
    skillStats.isSymbolicLink() ||
    !skillStats.isFile() ||
    skillStats.size > MAX_PIPELINE_SKILL_FILE_BYTES
  ) {
    return false
  }
  const checkTree = async (currentDir: string): Promise<boolean> => {
    const entries = await readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const childPath = join(currentDir, entry.name)
      const childStats = await lstatOrNull(childPath)
      if (!childStats) {
        continue
      }
      if (childStats.isSymbolicLink()) {
        return false
      }
      const canonicalChild = await realpath(childPath).catch(() => null)
      if (
        !canonicalChild ||
        !isPathContainedInCanonicalRoot(canonicalSource, canonicalChild, { allowEqual: false })
      ) {
        return false
      }
      if (childStats.isDirectory() && !(await checkTree(childPath))) {
        return false
      }
    }
    return true
  }
  return checkTree(sourceDir)
}

export async function removeManagedEntrySafely(
  targetSkillDir: string,
  slug: string
): Promise<void> {
  if (!isValidPipelineSlug(slug)) {
    return
  }
  const dirStats = await lstatOrNull(targetSkillDir)
  if (!dirStats || dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
    return
  }
  const canonicalParent = await realpath(targetSkillDir).catch(() => null)
  if (!canonicalParent) {
    return
  }
  const candidate = join(targetSkillDir, slug)
  const candidateStats = await lstatOrNull(candidate)
  if (!candidateStats) {
    return
  }
  if (candidateStats.isSymbolicLink()) {
    await rm(candidate, { force: true }).catch(() => {})
    return
  }
  const canonicalCandidate = await realpath(candidate).catch(() => null)
  if (
    !canonicalCandidate ||
    !isPathContainedInCanonicalRoot(canonicalParent, canonicalCandidate, { allowEqual: false })
  ) {
    return
  }
  await rm(candidate, { recursive: true, force: true })
}

export async function copyPipelineIntoTargetDir(
  sourceDir: string,
  targetSkillDir: string,
  slug: string,
  wasManaged: boolean
): Promise<boolean> {
  if (!(await isSourcePackageSafe(sourceDir))) {
    return false
  }
  const canonicalTargetRoot = await ensureSafeDirectory(targetSkillDir)
  const targetDir = join(targetSkillDir, slug)
  const existingStats = await lstatOrNull(targetDir)
  if ((existingStats && !wasManaged) || existingStats?.isSymbolicLink()) {
    return false
  }
  const tempName = `.tmp-pipeline-${slug}-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  const tempDir = join(targetSkillDir, tempName)
  try {
    await cp(sourceDir, tempDir, { recursive: true })
    const tempStats = await lstatOrNull(tempDir)
    if (!tempStats || tempStats.isSymbolicLink()) {
      throw new Error(`Invalid temporary pipeline copy "${tempDir}".`)
    }
    const canonicalTemp = await realpath(tempDir)
    if (
      !isPathContainedInCanonicalRoot(canonicalTargetRoot, canonicalTemp, { allowEqual: false })
    ) {
      throw new Error(`Temporary pipeline copy "${tempDir}" escaped target directory.`)
    }
    if (existingStats) {
      await removeManagedEntrySafely(targetSkillDir, slug)
    }
    await renameSkillPathWithWindowsRetry(tempDir, targetDir)
    return true
  } catch {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    return false
  }
}

export async function resolveTargetSkillDir(
  skillDir: string,
  canonicalHome: string,
  allowOutsideHome: boolean
): Promise<string | null> {
  const stats = await lstatOrNull(skillDir)
  if (!stats) {
    return allowOutsideHome
      ? ensureSafeDirectory(skillDir)
      : ensureSafeDirectory(skillDir, canonicalHome)
  }
  if (stats.isSymbolicLink()) {
    const resolvedTarget = await realpath(skillDir).catch(() => null)
    if (
      !resolvedTarget ||
      !isPathContainedInCanonicalRoot(canonicalHome, resolvedTarget, { allowEqual: false })
    ) {
      return null
    }
    const targetStats = await lstatOrNull(resolvedTarget)
    return targetStats && !targetStats.isSymbolicLink() && targetStats.isDirectory()
      ? resolvedTarget
      : null
  }
  if (!stats.isDirectory()) {
    return null
  }
  const canonicalDir = await realpath(skillDir).catch(() => null)
  if (!canonicalDir) {
    return null
  }
  if (
    !allowOutsideHome &&
    !isPathContainedInCanonicalRoot(canonicalHome, canonicalDir, { allowEqual: false })
  ) {
    return null
  }
  return canonicalDir
}
