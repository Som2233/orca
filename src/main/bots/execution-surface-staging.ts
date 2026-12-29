import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  assertAllowedMountPaths,
  type MountPathValidationOptions
} from '../bot-capabilities/mount-path-policy'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import {
  parseStagedWritableDirs,
  parseWritablePathsFromLease
} from './cross-bot-dispatch-surface-records'
import {
  assertDestinationAncestorsSafe,
  baselineMetaFilePath,
  normalizeRelativeKey,
  readStagingBaselineManifest,
  sha256File,
  STAGING_DIR_NAME,
  writeStagingBaselineManifest
} from './execution-surface-staging-baseline'

const SAFE_DISPATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export type CommitStagedWritableDirOptions = MountPathValidationOptions & {
  writablePath: string
  dispatchId: string
  /** Optional move implementation used in tests to inject deterministic mid-commit failures. */
  moveFile?: (sourceFile: string, destinationFile: string) => Promise<void>
}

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
  const stagingDir = join(canonicalWritablePath, STAGING_DIR_NAME, input.dispatchId)
  await mkdir(stagingDir, { recursive: true })
  const canonicalStaging = await realpath(stagingDir)
  if (!isPathEqualOrUnder(canonicalStaging, canonicalWritablePath, platform)) {
    throw new OrchestrationError(
      'disallowed_mount_path',
      'Staged writable directory escaped its target writablePath.'
    )
  }
  await writeStagingBaselineManifest(canonicalWritablePath, input.dispatchId, platform)
  return { canonicalWritablePath, stagingDir: canonicalStaging }
}

export async function abortStagedWritableDir(
  input: { writablePath: string; dispatchId: string } & MountPathValidationOptions
): Promise<void> {
  if (!SAFE_DISPATCH_ID_PATTERN.test(input.dispatchId)) {
    throw new OrchestrationError('invalid_dispatch_id', `Invalid dispatchId: ${input.dispatchId}`)
  }
  await assertAllowedMountPaths({ writablePaths: [input.writablePath] }, input)
  const canonicalWritablePath = await realpath(input.writablePath).catch(() => null)
  if (!canonicalWritablePath) {
    return
  }
  const stagingRoot = join(canonicalWritablePath, STAGING_DIR_NAME, input.dispatchId)
  const metaPath = baselineMetaFilePath(canonicalWritablePath, input.dispatchId)
  await Promise.all([
    rm(stagingRoot, { recursive: true, force: true }),
    rm(metaPath, { force: true })
  ])
}

/** Safely and idempotently aborts all uncommitted `.orca-staging/<id>` dirs recorded on a lease. */
export async function abortWatchdogLeaseStagingDirs(
  lease: { mountedResourcesJson: string; dispatchId?: string | null; askId?: string | null },
  pathOptions?: MountPathValidationOptions
): Promise<void> {
  const seen = new Set<string>()
  const writablePaths = parseWritablePathsFromLease(lease.mountedResourcesJson)
  const targets: { writablePath: string; dispatchId: string }[] = [
    ...parseStagedWritableDirs(lease.mountedResourcesJson).map(({ writablePath, dispatchId }) => ({
      writablePath,
      dispatchId
    })),
    ...(lease.dispatchId
      ? writablePaths.map((writablePath) => ({ writablePath, dispatchId: lease.dispatchId! }))
      : []),
    ...(lease.askId
      ? writablePaths.map((writablePath) => ({ writablePath, dispatchId: lease.askId! }))
      : [])
  ]
  for (const target of targets) {
    const key = `${target.writablePath}\0${target.dispatchId}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    await abortStagedWritableDir({ ...pathOptions, ...target }).catch(() => undefined)
  }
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

async function defaultMoveFile(sourceFile: string, destinationFile: string): Promise<void> {
  try {
    await rename(sourceFile, destinationFile)
  } catch {
    await copyFile(sourceFile, destinationFile)
    await rm(sourceFile, { force: true })
  }
}

type PlannedCommitEntry = {
  sourceFile: string
  rel: string
  destination: string
  destExisted: boolean
}

export async function commitStagedWritableDir(
  input: CommitStagedWritableDirOptions
): Promise<{ committedFiles: string[] }> {
  if (!SAFE_DISPATCH_ID_PATTERN.test(input.dispatchId)) {
    throw new OrchestrationError('invalid_dispatch_id', `Invalid dispatchId: ${input.dispatchId}`)
  }
  const platform = input.platform ?? process.platform
  await assertAllowedMountPaths({ writablePaths: [input.writablePath] }, input)
  const canonicalWritablePath = await realpath(input.writablePath)
  const stagingRoot = join(canonicalWritablePath, STAGING_DIR_NAME, input.dispatchId)
  const metaPath = baselineMetaFilePath(canonicalWritablePath, input.dispatchId)
  const rollbackDir = join(
    canonicalWritablePath,
    STAGING_DIR_NAME,
    `.rollback-${input.dispatchId}-${randomUUID().slice(0, 8)}`
  )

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

  try {
    // Phase 1: pre-validate EVERY staged file and destination before mutating anything on disk.
    const stagedFiles: string[] = []
    await collectStagedFiles(canonicalStaging, canonicalStaging, platform, stagedFiles)
    stagedFiles.sort((left, right) => left.localeCompare(right))
    const baseline = await readStagingBaselineManifest(canonicalWritablePath, input.dispatchId)

    const plan: PlannedCommitEntry[] = []
    for (const sourceFile of stagedFiles) {
      const rel = relative(canonicalStaging, sourceFile)
      const normalizedRel = normalizeRelativeKey(rel)
      if (
        !rel ||
        normalizedRel === '..' ||
        normalizedRel.startsWith('../') ||
        normalizedRel === STAGING_DIR_NAME ||
        normalizedRel.startsWith(`${STAGING_DIR_NAME}/`)
      ) {
        throw new OrchestrationError('disallowed_staging_escape', `Unsafe relative path: ${rel}`)
      }
      const destination = resolve(canonicalWritablePath, rel)
      if (!isPathEqualOrUnder(destination, canonicalWritablePath, platform)) {
        throw new OrchestrationError(
          'disallowed_staging_escape',
          `Destination escaped root: ${rel}`
        )
      }
      await assertDestinationAncestorsSafe(canonicalWritablePath, rel, platform)
      const destStat = await lstat(destination).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
      if (destStat?.isSymbolicLink()) {
        throw new OrchestrationError('disallowed_staging_symlink', `Target is a symlink: ${rel}`)
      }
      if (destStat && !destStat.isFile()) {
        throw new OrchestrationError(
          'staging_commit_conflict',
          `Target path exists and is not a regular file: ${rel}`
        )
      }
      if (destStat) {
        const canonicalDest = await realpath(destination)
        if (!isPathEqualOrUnder(canonicalDest, canonicalWritablePath, platform)) {
          throw new OrchestrationError(
            'disallowed_staging_escape',
            `Destination resolved outside writablePath: ${rel}`
          )
        }
      }
      if (baseline) {
        const baselineEntry = baseline.files[normalizedRel]
        if (baselineEntry) {
          if (!destStat) {
            throw new OrchestrationError(
              'staging_commit_conflict',
              `Target file was concurrently deleted since staging began: ${rel}`
            )
          }
          if ((await sha256File(destination)) !== baselineEntry.sha256) {
            throw new OrchestrationError(
              'staging_commit_conflict',
              `Target file was concurrently modified since staging began: ${rel}`
            )
          }
        } else if (destStat) {
          throw new OrchestrationError(
            'staging_commit_conflict',
            `Target file was concurrently created since staging began: ${rel}`
          )
        }
      }
      plan.push({ sourceFile, rel, destination, destExisted: destStat !== null })
    }

    // Phase 2: back up overwritten targets and apply atomically with full rollback on any failure.
    const moveFile = input.moveFile ?? defaultMoveFile
    const applied: { destination: string; backupPath: string | null }[] = []
    if (plan.some((entry) => entry.destExisted)) {
      await mkdir(rollbackDir, { recursive: true })
    }

    try {
      for (const [index, entry] of plan.entries()) {
        await mkdir(dirname(entry.destination), { recursive: true })
        let backupPath: string | null = null
        if (entry.destExisted) {
          backupPath = join(rollbackDir, `${index}.bak`)
          await copyFile(entry.destination, backupPath)
        }
        await moveFile(entry.sourceFile, entry.destination)
        applied.push({ destination: entry.destination, backupPath })
      }
    } catch (commitError) {
      for (const entry of applied.toReversed()) {
        const restore =
          entry.backupPath !== null
            ? copyFile(entry.backupPath, entry.destination)
            : rm(entry.destination, { force: true })
        await restore.catch(() => {})
      }
      throw commitError
    }

    return { committedFiles: plan.map((entry) => entry.rel) }
  } finally {
    await Promise.all([
      rm(rollbackDir, { recursive: true, force: true }),
      rm(canonicalStaging, { recursive: true, force: true }),
      rm(metaPath, { force: true })
    ])
  }
}
