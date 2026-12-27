import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export const STAGING_DIR_NAME = '.orca-staging'
const STAGING_META_DIR_NAME = '.meta'

export type BaselineFileMetadata = {
  exists: true
  mtimeMs: number
  size: number
  sha256: string
}

export type StagingBaselineManifest = {
  version: 1
  dispatchId: string
  capturedAt: number
  files: Record<string, BaselineFileMetadata>
}

export function normalizeRelativeKey(rel: string): string {
  return rel.split(sep).join('/')
}

export async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

export function baselineMetaFilePath(canonicalWritablePath: string, dispatchId: string): string {
  return join(
    canonicalWritablePath,
    STAGING_DIR_NAME,
    STAGING_META_DIR_NAME,
    `${dispatchId}.baseline.json`
  )
}

async function captureBaselineFiles(
  currentDir: string,
  canonicalWritablePath: string,
  platform: NodeJS.Platform,
  files: Record<string, BaselineFileMetadata>
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    if (currentDir === canonicalWritablePath && entry.name === STAGING_DIR_NAME) {
      continue
    }
    const child = join(currentDir, entry.name)
    const stat = await lstat(child)
    if (stat.isSymbolicLink()) {
      continue
    }
    const canonicalChild = await realpath(child)
    if (!isPathEqualOrUnder(canonicalChild, canonicalWritablePath, platform)) {
      continue
    }
    if (stat.isDirectory()) {
      await captureBaselineFiles(canonicalChild, canonicalWritablePath, platform, files)
    } else if (stat.isFile()) {
      const rel = normalizeRelativeKey(relative(canonicalWritablePath, canonicalChild))
      files[rel] = {
        exists: true,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        sha256: await sha256File(canonicalChild)
      }
    }
  }
}

export async function writeStagingBaselineManifest(
  canonicalWritablePath: string,
  dispatchId: string,
  platform: NodeJS.Platform
): Promise<void> {
  const baselineFiles: Record<string, BaselineFileMetadata> = {}
  await captureBaselineFiles(canonicalWritablePath, canonicalWritablePath, platform, baselineFiles)
  const metaPath = baselineMetaFilePath(canonicalWritablePath, dispatchId)
  await mkdir(dirname(metaPath), { recursive: true })
  const manifest: StagingBaselineManifest = {
    version: 1,
    dispatchId,
    capturedAt: Date.now(),
    files: baselineFiles
  }
  await writeFileDurable(
    durableWriteTempPath(metaPath),
    metaPath,
    `${JSON.stringify(manifest, null, 2)}\n`
  )
}

function parseBaselineManifest(raw: unknown): StagingBaselineManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const obj = Object.fromEntries(Object.entries(raw))
  if (
    obj.version !== 1 ||
    typeof obj.dispatchId !== 'string' ||
    typeof obj.capturedAt !== 'number' ||
    !obj.files ||
    typeof obj.files !== 'object' ||
    Array.isArray(obj.files)
  ) {
    return null
  }
  const files: Record<string, BaselineFileMetadata> = {}
  for (const [key, value] of Object.entries(obj.files)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue
    }
    const entry = Object.fromEntries(Object.entries(value))
    if (
      entry.exists === true &&
      typeof entry.mtimeMs === 'number' &&
      typeof entry.size === 'number' &&
      typeof entry.sha256 === 'string'
    ) {
      files[key] = {
        exists: true,
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        sha256: entry.sha256
      }
    }
  }
  return { version: 1, dispatchId: obj.dispatchId, capturedAt: obj.capturedAt, files }
}

export async function readStagingBaselineManifest(
  canonicalWritablePath: string,
  dispatchId: string
): Promise<StagingBaselineManifest | null> {
  const metaPath = baselineMetaFilePath(canonicalWritablePath, dispatchId)
  try {
    return parseBaselineManifest(JSON.parse(await readFile(metaPath, 'utf8')))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    return null
  }
}

/** Verifies every existing ancestor segment between writable root and destination is a real in-bounds directory. */
export async function assertDestinationAncestorsSafe(
  canonicalWritablePath: string,
  rel: string,
  platform: NodeJS.Platform
): Promise<void> {
  const parts = normalizeRelativeKey(rel).split('/').filter(Boolean)
  let current = canonicalWritablePath
  for (const segment of parts.slice(0, -1)) {
    current = join(current, segment)
    const stat = await lstat(current).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (stat === null) {
      break
    }
    if (stat.isSymbolicLink()) {
      throw new OrchestrationError(
        'disallowed_staging_symlink',
        `Destination ancestor is a symlink: ${rel}`
      )
    }
    if (!stat.isDirectory()) {
      throw new OrchestrationError(
        'staging_commit_conflict',
        `Destination ancestor is not a directory: ${rel}`
      )
    }
    const canonicalAncestor = await realpath(current)
    if (!isPathEqualOrUnder(canonicalAncestor, canonicalWritablePath, platform)) {
      throw new OrchestrationError(
        'disallowed_staging_escape',
        `Destination ancestor escaped writablePath: ${rel}`
      )
    }
  }
}
