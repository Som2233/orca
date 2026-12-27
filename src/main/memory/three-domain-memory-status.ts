import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { textLineCount } from '../../shared/bots/bot-text-scan'
import {
  MEMORY_CAPACITY_LIMITS,
  type MemoryStatusResult
} from '../../shared/memory/three-domain-memory-types'
import type { MemoryStatusInput } from '../../shared/rpc-contract/memory-params'
import { isPlainRecord } from '../../shared/validation/plain-record'
import {
  assertContainedMemoryPath,
  assertValidScopeKey,
  legacyProjectCandidates,
  memoryMetaDirectory,
  readScopeIndexWithFallback,
  resolveMemoryRoot,
  scopeInboxDirectory,
  scopeWikiDirectory,
  sharedIndexFilePath
} from './three-domain-memory-root'

const PINNED_FRONTMATTER_PATTERN = /^pinned:\s*true\b/m

function lineCountOf(content: string | null): number {
  return content && content.length > 0 ? textLineCount(content) : 0
}

async function listMarkdownFilesShallow(dir: string, memoryRoot: string): Promise<string[]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) {
      continue
    }
    files.push(assertContainedMemoryPath(memoryRoot, join(dir, entry.name)))
  }
  return files.sort((a, b) => a.localeCompare(b))
}

async function countInboxNotes(
  dir: string,
  memoryRoot: string
): Promise<{ total: number; pinned: number }> {
  const files = await listMarkdownFilesShallow(dir, memoryRoot)
  let pinned = 0
  for (const filePath of files) {
    const text = await fsp.readFile(filePath, 'utf8').catch(() => null)
    if (text && PINNED_FRONTMATTER_PATTERN.test(text)) {
      pinned += 1
    }
  }
  return { total: files.length, pinned }
}

async function readDreamerLockStatus(
  memoryRoot: string
): Promise<MemoryStatusResult['dreamerLock']> {
  const raw = await fsp
    .readFile(join(memoryMetaDirectory(memoryRoot), 'dreamer.lock'), 'utf8')
    .catch(() => null)
  if (raw === null) {
    return { present: false, pid: null, startedAt: null, heartbeat: null }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) {
      return { present: true, pid: null, startedAt: null, heartbeat: null }
    }
    return {
      present: true,
      pid: typeof parsed.pid === 'number' ? parsed.pid : null,
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : null,
      heartbeat: typeof parsed.heartbeat === 'string' ? parsed.heartbeat : null
    }
  } catch {
    const map = new Map(
      raw
        .split(/\r?\n/)
        .map((line) => line.split('='))
        .filter((parts): parts is [string, string, ...string[]] => parts.length >= 2)
        .map(([k, ...v]) => [k.trim(), v.join('=').trim()] as const)
    )
    const rawPid = map.get('pid')
    return {
      present: true,
      pid: rawPid && /^\d+$/.test(rawPid) ? Number(rawPid) : null,
      startedAt: map.get('startedAt') ?? null,
      heartbeat: map.get('heartbeat') ?? null
    }
  }
}

async function readLastDreamTimestamp(memoryRoot: string): Promise<string | null> {
  const path = join(memoryMetaDirectory(memoryRoot), 'last-dream.txt')
  const raw = await fsp.readFile(path, 'utf8').catch(() => null)
  if (raw === null) {
    return null
  }
  if (raw.trim().length > 0) {
    return raw.trim()
  }
  return (await fsp.stat(path).catch(() => null))?.mtime.toISOString() ?? null
}

export async function getThreeDomainMemoryStatus(
  params: MemoryStatusInput,
  options?: { memoryRoot?: string }
): Promise<MemoryStatusResult> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options?.memoryRoot })
  const scope = assertValidScopeKey(params.scope ?? 'shared')

  const scopeIndexRead =
    scope === 'shared'
      ? { exists: false, legacyFallback: false, content: null }
      : await readScopeIndexWithFallback(memoryRoot, scope)
  const scopeIndexLines = lineCountOf(scopeIndexRead.content)

  let wikiPages = 0
  if (scope !== 'shared') {
    const primaryWiki = await listMarkdownFilesShallow(
      scopeWikiDirectory(memoryRoot, scope),
      memoryRoot
    )
    if (primaryWiki.length > 0) {
      wikiPages = primaryWiki.length
    } else {
      for (const legacyDir of legacyProjectCandidates(memoryRoot, scope)) {
        const legacyWiki = await listMarkdownFilesShallow(join(legacyDir, 'wiki'), memoryRoot)
        if (legacyWiki.length > 0) {
          wikiPages = legacyWiki.length
          break
        }
      }
    }
  }

  const sharedIndexContent = await fsp
    .readFile(sharedIndexFilePath(memoryRoot), 'utf8')
    .catch(() => null)
  const sharedIndexLines = lineCountOf(sharedIndexContent)

  const [scopeInbox, sharedInbox, dreamerLock, lastDreamAt] = await Promise.all([
    scope === 'shared'
      ? Promise.resolve({ total: 0, pinned: 0 })
      : countInboxNotes(scopeInboxDirectory(memoryRoot, scope), memoryRoot),
    countInboxNotes(scopeInboxDirectory(memoryRoot, 'shared'), memoryRoot),
    readDreamerLockStatus(memoryRoot),
    readLastDreamTimestamp(memoryRoot)
  ])

  return {
    scope,
    memoryRoot,
    limits: MEMORY_CAPACITY_LIMITS,
    scopeIndex: {
      exists: scopeIndexRead.exists,
      legacyFallback: scopeIndexRead.legacyFallback,
      lines: scopeIndexLines,
      maxLines: MEMORY_CAPACITY_LIMITS.SCOPE_INDEX_MAX_LINES,
      overLimit: scopeIndexLines > MEMORY_CAPACITY_LIMITS.SCOPE_INDEX_MAX_LINES
    },
    scopeWiki: {
      pages: wikiPages,
      maxPages: MEMORY_CAPACITY_LIMITS.SCOPE_WIKI_MAX_PAGES,
      overLimit: wikiPages > MEMORY_CAPACITY_LIMITS.SCOPE_WIKI_MAX_PAGES
    },
    sharedIndex: {
      exists: sharedIndexContent !== null,
      lines: sharedIndexLines,
      maxLines: MEMORY_CAPACITY_LIMITS.SHARED_INDEX_MAX_LINES,
      overLimit: sharedIndexLines > MEMORY_CAPACITY_LIMITS.SHARED_INDEX_MAX_LINES
    },
    inbox: {
      scopeNotes: scopeInbox.total,
      sharedNotes: sharedInbox.total,
      pinnedNotes: scopeInbox.pinned + sharedInbox.pinned
    },
    lastDreamAt,
    dreamerLock
  }
}
