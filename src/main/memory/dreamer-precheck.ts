// Dreamer Step 1: note frontmatter parser, scope discovery, and zero-token precheck (SRC-33).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import type {
  MemoryNote,
  MemoryNoteKind,
  MemoryTrustLevel
} from '../../shared/memory/three-domain-memory-types'
import {
  assertValidScopeKey,
  memoryMetaDirectory,
  scopeInboxDirectory
} from './three-domain-memory-root'

export const DREAMER_PRECHECK_MIN_NOTES = 5
export const DREAMER_PRECHECK_STALE_MS = 72 * 60 * 60 * 1000

export type DreamerPrecheckResult = {
  shouldRun: boolean
  reason: 'forced' | 'inbox_threshold' | 'pinned_present' | 'stale_with_notes' | 'idle'
  totalInboxNotes: number
  pinnedNotes: number
  hoursSinceLastDream: number | null
  scopes: string[]
}

function parseMemoryNoteKind(raw: string | undefined): MemoryNoteKind {
  switch (raw) {
    case 'convention':
    case 'pitfall':
    case 'decision':
    case 'preference':
    case 'workflow-candidate':
      return raw
    case undefined:
      return 'convention'
    default:
      return 'convention'
  }
}

function parseFrontmatterList(raw: string): string[] {
  const trimmed = raw.trim()
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  return inner
    .split(',')
    .map((entry) => entry.trim().replace(/^['"]|['"]$/g, ''))
    .filter((entry) => entry.length > 0)
}

export function parseMemoryNoteMarkdown(raw: string, fallbackScope: string): MemoryNote | null {
  const normalized = raw.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized)
  if (!match) {
    const body = normalized.trim()
    if (!body) {
      return null
    }
    return {
      scope: fallbackScope,
      kind: 'convention',
      source: ['host:legacy'],
      trust: 'internal',
      pinned: false,
      body
    }
  }
  const fields = new Map<string, string>()
  for (const line of match[1]!.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) {
      continue
    }
    fields.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim())
  }
  const rawScope =
    fields
      .get('scope')
      ?.replace(/^scope:/, '')
      .trim() || fallbackScope
  const kind = parseMemoryNoteKind(fields.get('kind'))
  const trust: MemoryTrustLevel = fields.get('trust') === 'external' ? 'external' : 'internal'
  const pinned = fields.get('pinned') === 'true'
  const expires = fields.get('expires') || undefined
  const roles = fields.has('roles') ? parseFrontmatterList(fields.get('roles')!) : undefined
  const source = fields.has('source')
    ? parseFrontmatterList(fields.get('source')!)
    : ['host:unknown']
  const body = match[2]!.trim()
  if (!body) {
    return null
  }
  return {
    scope: rawScope,
    kind,
    source,
    trust,
    pinned,
    ...(expires ? { expires } : {}),
    ...(roles && roles.length > 0 ? { roles } : {}),
    body
  }
}

export async function discoverMemoryScopes(memoryRoot: string): Promise<string[]> {
  const scopesDir = join(memoryRoot, 'scopes')
  const entries = await fsp.readdir(scopesDir, { withFileTypes: true }).catch(() => [])
  const scopes: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      try {
        scopes.push(assertValidScopeKey(entry.name))
      } catch {
        // Ignore invalid directory names
      }
    }
  }
  scopes.sort((a, b) => a.localeCompare(b))
  return scopes
}

export async function listInboxFiles(inboxDir: string): Promise<string[]> {
  const entries = await fsp.readdir(inboxDir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => join(inboxDir, entry.name))
    .sort((a, b) => a.localeCompare(b))
}

/** Step 1a: Zero-token precheck (`inbox >= 5` OR `pinned: true` OR `> 72h` with `inbox > 0`). */
export async function evaluateDreamerPrecheck(options: {
  memoryRoot: string
  scopes?: readonly string[]
  force?: boolean
  nowMs?: number
}): Promise<DreamerPrecheckResult> {
  const nowMs = options.nowMs ?? Date.now()
  const discovered = options.scopes?.length
    ? [...new Set(options.scopes.map((s) => assertValidScopeKey(s)))]
    : [...(await discoverMemoryScopes(options.memoryRoot)), 'shared']
  const scopes = discovered.includes('shared') ? discovered : [...discovered, 'shared']

  let totalInboxNotes = 0
  let pinnedNotes = 0
  for (const scope of scopes) {
    const files = await listInboxFiles(scopeInboxDirectory(options.memoryRoot, scope))
    totalInboxNotes += files.length
    for (const file of files) {
      const text = await fsp.readFile(file, 'utf8').catch(() => '')
      if (/^pinned:\s*true\b/m.test(text)) {
        pinnedNotes += 1
      }
    }
  }

  const stampPath = join(memoryMetaDirectory(options.memoryRoot), 'last-dream.txt')
  const rawStamp = await fsp.readFile(stampPath, 'utf8').catch(() => null)
  let hoursSinceLastDream: number | null = null
  if (rawStamp !== null) {
    const parsedMs = Date.parse(rawStamp.trim())
    const stampMs = Number.isFinite(parsedMs)
      ? parsedMs
      : ((await fsp.stat(stampPath).catch(() => null))?.mtimeMs ?? null)
    if (stampMs !== null) {
      hoursSinceLastDream = Math.max(0, (nowMs - stampMs) / (60 * 60 * 1000))
    }
  }

  if (options.force) {
    return {
      shouldRun: true,
      reason: 'forced',
      totalInboxNotes,
      pinnedNotes,
      hoursSinceLastDream,
      scopes
    }
  }
  if (totalInboxNotes >= DREAMER_PRECHECK_MIN_NOTES) {
    return {
      shouldRun: true,
      reason: 'inbox_threshold',
      totalInboxNotes,
      pinnedNotes,
      hoursSinceLastDream,
      scopes
    }
  }
  if (pinnedNotes > 0) {
    return {
      shouldRun: true,
      reason: 'pinned_present',
      totalInboxNotes,
      pinnedNotes,
      hoursSinceLastDream,
      scopes
    }
  }
  const stale =
    hoursSinceLastDream === null || hoursSinceLastDream * 3_600_000 > DREAMER_PRECHECK_STALE_MS
  if (stale && totalInboxNotes > 0) {
    return {
      shouldRun: true,
      reason: 'stale_with_notes',
      totalInboxNotes,
      pinnedNotes,
      hoursSinceLastDream,
      scopes
    }
  }
  return {
    shouldRun: false,
    reason: 'idle',
    totalInboxNotes,
    pinnedNotes,
    hoursSinceLastDream,
    scopes
  }
}
