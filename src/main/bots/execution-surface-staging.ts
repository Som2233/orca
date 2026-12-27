import { copyFile, lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import {
  assertAllowedMountPaths,
  type MountPathValidationOptions
} from '../bot-capabilities/mount-path-policy'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

const SAFE_DISPATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export async function prepareStagedWritableDir(
  input: { writablePath: string; dispatchId: string } & MountPathValidationOptions
): Promise<{ canonicalWritablePath: string; stagingDir: string }> {
  if (!SAFE_DISPATCH_ID_PATTERN.test(input.dispatchId)) {
    throw new OrchestrationError('invalid_dispatch_id', `Invalid dispatchId: ${input.dispatchId}`)
  }
  const platform = input.platform ?? process.platform
  await assertAllowedMountPaths({ writablePaths: [input.writablePath] }, input)
  await mkdir(input.writablePath, { recursive: true })
  const canonicalWritablePath = await realpath(input.writablePath)
  const stagingDir = join(canonicalWritablePath, '.orca-staging', input.dispatchId)
  await mkdir(stagingDir, { recursive: true })
  const canonicalStaging = await realpath(stagingDir)
  if (!isPathEqualOrUnder(canonicalStaging, canonicalWritablePath, platform)) {
    throw new OrchestrationError(
      'disallowed_mount_path',
      'Staged writable directory escaped its target writablePath.'
    )
  }
  return { canonicalWritablePath, stagingDir: canonicalStaging }
}

async function collectStagedFiles(
  currentDir: string,
  canonicalStaging: string,
  platform: NodeJS.Platform,
  collected: string[]
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const child = join(currentDir, entry.name)
    const stat = await lstat(child)
    if (stat.isSymbolicLink()) {
      throw new OrchestrationError(
        'disallowed_staging_symlink',
        `Staged output contains disallowed symlink: ${entry.name}`
      )
    }
    const canonicalChild = await realpath(child)
    if (!isPathEqualOrUnder(canonicalChild, canonicalStaging, platform)) {
      throw new OrchestrationError(
        'disallowed_staging_escape',
        `Staged entry escapes staging root: ${entry.name}`
      )
    }
    if (stat.isDirectory()) {
      await collectStagedFiles(canonicalChild, canonicalStaging, platform, collected)
    } else if (stat.isFile()) {
      collected.push(canonicalChild)
    }
  }
}

export async function commitStagedWritableDir(
  input: { writablePath: string; dispatchId: string } & MountPathValidationOptions
): Promise<{ committedFiles: string[] }> {
  if (!SAFE_DISPATCH_ID_PATTERN.test(input.dispatchId)) {
    throw new OrchestrationError('invalid_dispatch_id', `Invalid dispatchId: ${input.dispatchId}`)
  }
  const platform = input.platform ?? process.platform
  await assertAllowedMountPaths({ writablePaths: [input.writablePath] }, input)
  const canonicalWritablePath = await realpath(input.writablePath)
  const stagingRoot = join(canonicalWritablePath, '.orca-staging', input.dispatchId)
  const stagingStat = await lstat(stagingRoot)
  if (stagingStat.isSymbolicLink() || !stagingStat.isDirectory()) {
    throw new OrchestrationError(
      'disallowed_staging_symlink',
      'Staging root must be a real directory.'
    )
  }
  const canonicalStaging = await realpath(stagingRoot)
  if (!isPathEqualOrUnder(canonicalStaging, canonicalWritablePath, platform)) {
    throw new OrchestrationError('disallowed_staging_escape', 'Staging root escaped writablePath.')
  }
  const files: string[] = []
  await collectStagedFiles(canonicalStaging, canonicalStaging, platform, files)
  const committedFiles: string[] = []
  for (const sourceFile of files) {
    const rel = relative(canonicalStaging, sourceFile)
    if (!rel || rel.startsWith('..') || rel.startsWith('.orca-staging')) {
      throw new OrchestrationError('disallowed_staging_escape', `Unsafe relative path: ${rel}`)
    }
    const destination = resolve(canonicalWritablePath, rel)
    if (!isPathEqualOrUnder(destination, canonicalWritablePath, platform)) {
      throw new OrchestrationError('disallowed_staging_escape', `Destination escaped root: ${rel}`)
    }
    await mkdir(dirname(destination), { recursive: true })
    const destStat = await lstat(destination).catch(() => null)
    if (destStat?.isSymbolicLink()) {
      throw new OrchestrationError('disallowed_staging_symlink', `Target is a symlink: ${rel}`)
    }
    try {
      await rename(sourceFile, destination)
    } catch {
      await copyFile(sourceFile, destination)
      await rm(sourceFile, { force: true })
    }
    committedFiles.push(rel)
  }
  await rm(canonicalStaging, { recursive: true, force: true })
  return { committedFiles }
}
