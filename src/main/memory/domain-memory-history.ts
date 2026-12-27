// External 90-day tamper-proof history & 1-click Undo for three-domain memory (<userData>/memory-history/<scopeKey>.json) (SRC-33).
import { randomUUID } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BOT_MEMORY_HISTORY_DAYS } from '../../shared/bots/bot-memory-history'
import type { DreamerMode } from '../../shared/memory/three-domain-memory-types'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { writeFileDurable, durableWriteTempPath } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import {
  assertContainedMemoryPath,
  assertValidScopeKey,
  resolveMemoryRoot
} from './three-domain-memory-root'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_SNAPSHOTS_PER_SCOPE = 200
export const DOMAIN_MEMORY_HISTORY_DAYS = BOT_MEMORY_HISTORY_DAYS

async function writePrivateJsonDurable(filePath: string, content: string): Promise<void> {
  await fsp.mkdir(dirname(filePath), { recursive: true })
  await writeFileDurable(durableWriteTempPath(filePath), filePath, content)
  await fsp.chmod(filePath, 0o600).catch(() => {})
}

export type DomainMemoryFileSnapshot = {
  relativePath: string
  beforeContent: string | null
  afterContent: string | null
}

export type DomainMemoryHistoryEntry = {
  snapshotId: string
  scopeKey: string
  batchId: string
  kind: 'dreamer' | 'undo'
  createdAt: number
  summary: string
  undoneSnapshotId?: string
  removedIndexLines: string[]
  files: DomainMemoryFileSnapshot[]
}

export type DomainMemoryHistoryUndoResult = {
  scopeKey: string
  undoneSnapshotId: string
  undoEntryId: string
  restoredFiles: string[]
}

export function domainMemoryHistoryDirectory(
  userDataPath: string = getProfileUserDataPath()
): string {
  return join(userDataPath, 'memory-history')
}

export function domainMemoryHistoryFilePath(
  scopeKey: string,
  userDataPath: string = getProfileUserDataPath()
): string {
  const safeKey = assertValidScopeKey(scopeKey)
  return join(domainMemoryHistoryDirectory(userDataPath), `${encodeURIComponent(safeKey)}.json`)
}

function parseFileSnapshot(value: unknown): DomainMemoryFileSnapshot | null {
  if (!isPlainRecord(value) || typeof value.relativePath !== 'string') {
    return null
  }
  const beforeContent = typeof value.beforeContent === 'string' ? value.beforeContent : null
  const afterContent = typeof value.afterContent === 'string' ? value.afterContent : null
  return { relativePath: value.relativePath, beforeContent, afterContent }
}

function parseHistoryEntry(value: unknown): DomainMemoryHistoryEntry | null {
  if (
    !isPlainRecord(value) ||
    typeof value.snapshotId !== 'string' ||
    typeof value.scopeKey !== 'string' ||
    typeof value.batchId !== 'string' ||
    (value.kind !== 'dreamer' && value.kind !== 'undo') ||
    typeof value.createdAt !== 'number' ||
    typeof value.summary !== 'string' ||
    !Array.isArray(value.files)
  ) {
    return null
  }
  const files = value.files
    .map(parseFileSnapshot)
    .filter((entry): entry is DomainMemoryFileSnapshot => entry !== null)
  const removedIndexLines = Array.isArray(value.removedIndexLines)
    ? value.removedIndexLines.filter((line): line is string => typeof line === 'string')
    : []
  return {
    snapshotId: value.snapshotId,
    scopeKey: value.scopeKey,
    batchId: value.batchId,
    kind: value.kind,
    createdAt: value.createdAt,
    summary: value.summary,
    ...(typeof value.undoneSnapshotId === 'string'
      ? { undoneSnapshotId: value.undoneSnapshotId }
      : {}),
    removedIndexLines,
    files
  }
}

export async function listDomainMemoryHistory(
  scopeKey: string,
  options: { userDataPath?: string; now?: () => number } = {}
): Promise<DomainMemoryHistoryEntry[]> {
  const safeKey = assertValidScopeKey(scopeKey)
  const nowMs = (options.now ?? Date.now)()
  const cutoff = nowMs - DOMAIN_MEMORY_HISTORY_DAYS * DAY_MS
  const filePath = domainMemoryHistoryFilePath(safeKey, options.userDataPath)
  const raw = await fsp.readFile(filePath, 'utf8').catch(() => null)
  if (raw === null) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    const entries = parsed
      .map(parseHistoryEntry)
      .filter(
        (entry): entry is DomainMemoryHistoryEntry => entry !== null && entry.createdAt >= cutoff
      )
    entries.sort((a, b) => b.createdAt - a.createdAt)
    return entries.slice(0, MAX_SNAPSHOTS_PER_SCOPE)
  } catch {
    return []
  }
}

export async function appendDomainMemorySnapshot(
  input: {
    scopeKey: string
    batchId: string
    kind: 'dreamer' | 'undo'
    summary: string
    undoneSnapshotId?: string
    removedIndexLines?: readonly string[]
    files: readonly DomainMemoryFileSnapshot[]
  },
  options: { userDataPath?: string; now?: () => number } = {}
): Promise<DomainMemoryHistoryEntry> {
  const safeKey = assertValidScopeKey(input.scopeKey)
  const nowMs = (options.now ?? Date.now)()
  const existing = await listDomainMemoryHistory(safeKey, options)
  const entry: DomainMemoryHistoryEntry = {
    snapshotId: `snap_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
    scopeKey: safeKey,
    batchId: input.batchId,
    kind: input.kind,
    createdAt: nowMs,
    summary: input.summary,
    ...(input.undoneSnapshotId ? { undoneSnapshotId: input.undoneSnapshotId } : {}),
    removedIndexLines: [...(input.removedIndexLines ?? [])],
    files: [...input.files]
  }
  const next = [entry, ...existing].slice(0, MAX_SNAPSHOTS_PER_SCOPE)
  const filePath = domainMemoryHistoryFilePath(safeKey, options.userDataPath)
  await writePrivateJsonDurable(filePath, `${JSON.stringify(next, null, 2)}\n`)
  return entry
}

/**
 * Restores every L2/L3 file recorded in `snapshotId` atomically and appends an `'undo'`
 * audit entry into `<userData>/memory-history/<scopeKey>.json`.
 */
export async function undoDomainMemorySnapshot(
  input: { scopeKey: string; snapshotId: string },
  options: { memoryRoot?: string; userDataPath?: string; now?: () => number } = {}
): Promise<DomainMemoryHistoryUndoResult> {
  const safeKey = assertValidScopeKey(input.scopeKey)
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options.memoryRoot })
  const history = await listDomainMemoryHistory(safeKey, options)
  const target = history.find((entry) => entry.snapshotId === input.snapshotId)
  if (!target) {
    throw new Error(
      `Memory history snapshot "${input.snapshotId}" not found for scope "${safeKey}".`
    )
  }
  if (
    history.some((entry) => entry.kind === 'undo' && entry.undoneSnapshotId === input.snapshotId)
  ) {
    throw new Error(`Memory history snapshot "${input.snapshotId}" was already undone.`)
  }

  const restoredFiles: string[] = []
  const undoSnapshots: DomainMemoryFileSnapshot[] = []
  // Restore L2 files before L3 index files so index pointers never dangle.
  const orderedFiles = [...target.files].sort((a, b) => {
    const aIndex =
      a.relativePath.endsWith('SCOPE.md') || a.relativePath.endsWith('shared/index.md') ? 1 : 0
    const bIndex =
      b.relativePath.endsWith('SCOPE.md') || b.relativePath.endsWith('shared/index.md') ? 1 : 0
    return aIndex - bIndex
  })

  for (const file of orderedFiles) {
    const fullPath = assertContainedMemoryPath(memoryRoot, join(memoryRoot, file.relativePath))
    const currentContent = await fsp.readFile(fullPath, 'utf8').catch(() => null)
    if (file.beforeContent === null) {
      await fsp.rm(fullPath, { force: true })
    } else {
      await fsp.mkdir(dirname(fullPath), { recursive: true })
      await writeFileDurable(durableWriteTempPath(fullPath), fullPath, file.beforeContent)
    }
    restoredFiles.push(file.relativePath)
    undoSnapshots.push({
      relativePath: file.relativePath,
      beforeContent: currentContent,
      afterContent: file.beforeContent
    })
  }

  const undoEntry = await appendDomainMemorySnapshot(
    {
      scopeKey: safeKey,
      batchId: `undo-${target.batchId}`,
      kind: 'undo',
      summary: `Undid Dreamer batch ${target.batchId}`,
      undoneSnapshotId: target.snapshotId,
      files: undoSnapshots
    },
    options
  )

  return {
    scopeKey: safeKey,
    undoneSnapshotId: target.snapshotId,
    undoEntryId: undoEntry.snapshotId,
    restoredFiles
  }
}

export type DreamerConfigFile = {
  version: 1
  mode: DreamerMode
  updatedAt: string
}

function dreamerConfigPath(userDataPath: string = getProfileUserDataPath()): string {
  return join(userDataPath, 'control-plane', 'dreamer-config.json')
}

export async function readDreamerModeConfig(
  userDataPath: string = getProfileUserDataPath()
): Promise<DreamerConfigFile> {
  const raw = await fsp.readFile(dreamerConfigPath(userDataPath), 'utf8').catch(() => null)
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainRecord(parsed) && (parsed.mode === 'observe' || parsed.mode === 'auto')) {
        return {
          version: 1,
          mode: parsed.mode,
          updatedAt:
            typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString()
        }
      }
    } catch {
      // fall through to default
    }
  }
  const envDefault = process.env.DREAMER_MODE === 'observe' ? 'observe' : 'auto'
  return { version: 1, mode: envDefault, updatedAt: new Date(0).toISOString() }
}

export async function writeDreamerModeConfig(
  mode: DreamerMode,
  userDataPath: string = getProfileUserDataPath(),
  now: () => number = Date.now
): Promise<DreamerConfigFile> {
  const config: DreamerConfigFile = {
    version: 1,
    mode,
    updatedAt: new Date(now()).toISOString()
  }
  await writePrivateJsonDurable(
    dreamerConfigPath(userDataPath),
    `${JSON.stringify(config, null, 2)}\n`
  )
  return config
}
