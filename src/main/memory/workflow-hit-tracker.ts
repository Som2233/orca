// 30-day half-life hit tracking (_meta/hits.jsonl) and decayed-LFU scorer (SRC-34).
import * as fsp from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { MemoryHit } from '../../shared/memory/three-domain-memory-types'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { memoryMetaDirectory, resolveMemoryRoot } from './three-domain-memory-root'

export const DECAYED_LFU_HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000
export const MEMORY_HIT_WEIGHT_USED = 1
export const MEMORY_HIT_WEIGHT_READ = 0.25

function normalizeHitPath(rawPath: string, memoryRoot: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    return ''
  }
  const resolvedRoot = resolve(memoryRoot)
  const candidate = trimmed.replace(/\\/g, '/')
  const rootPosix = resolvedRoot.replace(/\\/g, '/')
  if (candidate.toLowerCase().startsWith(rootPosix.toLowerCase())) {
    const rel = relative(resolvedRoot, resolve(trimmed)).replace(/\\/g, '/')
    if (rel && !rel.startsWith('..')) {
      return rel
    }
  }
  return candidate.replace(/^\.\//, '')
}

/** Derives scope key from a memory-relative path (e.g. `scopes/acct-aws/wiki/auth.md` -> `acct-aws`). */
export function inferScopeFromMemoryPath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const scopeMatch = /^scopes\/([^/]+)\//.exec(normalized)
  if (scopeMatch?.[1]) {
    return scopeMatch[1]
  }
  const legacyMatch = /^projects\/([^/]+)\//.exec(normalized)
  if (legacyMatch?.[1]) {
    return legacyMatch[1]
  }
  if (normalized.startsWith('shared/')) {
    return 'shared'
  }
  return 'shared'
}

export function hitsJsonlPath(memoryRoot: string): string {
  return join(memoryMetaDirectory(memoryRoot), 'hits.jsonl')
}

/** Appends a single `MemoryHit` JSONL line to `~/.orca/memory/_meta/hits.jsonl`. */
export async function recordMemoryHit(
  hit: Omit<MemoryHit, 'ts'> & { ts?: string },
  options: { memoryRoot?: string; now?: () => number } = {}
): Promise<MemoryHit> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options.memoryRoot })
  const normalizedPath = normalizeHitPath(hit.path, memoryRoot)
  if (!normalizedPath) {
    throw new Error('Memory hit path cannot be empty.')
  }
  const entry: MemoryHit = {
    ts: hit.ts ?? new Date((options.now ?? Date.now)()).toISOString(),
    path: normalizedPath,
    scope: hit.scope.trim() || inferScopeFromMemoryPath(normalizedPath),
    ...(hit.runId ? { runId: hit.runId } : {}),
    actor: hit.actor.trim() || 'agent',
    used: hit.used === true
  }
  const metaDir = memoryMetaDirectory(memoryRoot)
  await fsp.mkdir(metaDir, { recursive: true })
  await fsp.appendFile(hitsJsonlPath(memoryRoot), `${JSON.stringify(entry)}\n`, 'utf8')
  return entry
}

function parseHitLine(line: string): MemoryHit | null {
  if (!line.trim()) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(line)
    if (
      !isPlainRecord(parsed) ||
      typeof parsed.ts !== 'string' ||
      typeof parsed.path !== 'string' ||
      typeof parsed.scope !== 'string' ||
      typeof parsed.actor !== 'string' ||
      typeof parsed.used !== 'boolean'
    ) {
      return null
    }
    return {
      ts: parsed.ts,
      path: parsed.path,
      scope: parsed.scope,
      ...(typeof parsed.runId === 'string' ? { runId: parsed.runId } : {}),
      actor: parsed.actor,
      used: parsed.used
    }
  } catch {
    return null
  }
}

export async function readMemoryHits(memoryRoot?: string): Promise<MemoryHit[]> {
  const root = resolveMemoryRoot({ memoryRootOverride: memoryRoot })
  const raw = await fsp.readFile(hitsJsonlPath(root), 'utf8').catch(() => null)
  if (!raw) {
    return []
  }
  return raw
    .split(/\r?\n/)
    .map(parseHitLine)
    .filter((entry): entry is MemoryHit => entry !== null)
}

/**
 * 30-day half-life decayed LFU formula (SSOT §2.5.2 / Memory Spec §4.3):
 *   S(p) = sum(w_i * 2^(-(t_now - t_i) / 30d)), w_i = 1.0 (used) or 0.25 (read-only)
 */
export function computeDecayedLfuScore(
  hits: readonly MemoryHit[],
  targetPath: string,
  nowMs: number = Date.now(),
  halfLifeMs: number = DECAYED_LFU_HALF_LIFE_MS
): number {
  const normalizedTarget = targetPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
  let score = 0
  for (const hit of hits) {
    const normalizedHit = hit.path.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
    if (normalizedHit !== normalizedTarget) {
      continue
    }
    const hitMs = Date.parse(hit.ts)
    if (!Number.isFinite(hitMs)) {
      continue
    }
    const elapsedMs = Math.max(0, nowMs - hitMs)
    const weight = hit.used ? MEMORY_HIT_WEIGHT_USED : MEMORY_HIT_WEIGHT_READ
    score += weight * 2 ** -(elapsedMs / halfLifeMs)
  }
  return score
}

/** Computes decayed LFU score map keyed by normalized relative path. */
export function buildDecayedLfuScoreMap(
  hits: readonly MemoryHit[],
  nowMs: number = Date.now()
): Map<string, number> {
  const totals = new Map<string, number>()
  for (const hit of hits) {
    const key = hit.path.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
    const hitMs = Date.parse(hit.ts)
    if (!Number.isFinite(hitMs)) {
      continue
    }
    const elapsedMs = Math.max(0, nowMs - hitMs)
    const weight = hit.used ? MEMORY_HIT_WEIGHT_USED : MEMORY_HIT_WEIGHT_READ
    totals.set(key, (totals.get(key) ?? 0) + weight * 2 ** -(elapsedMs / DECAYED_LFU_HALF_LIFE_MS))
  }
  return totals
}

const MAX_OBSERVED_KEYS = 256
const MAX_PATHS_PER_KEY = 64
const observedMemoryReadsByKey = new Map<string, Set<string>>()

/** Records memory paths read in PostToolUse hooks so settled completions can log `used: true` hits. */
export function recordObservedMemoryRead(
  keys: readonly (string | null | undefined)[],
  path: string
): void {
  const trimmed = path.trim()
  if (!trimmed) {
    return
  }
  for (const rawKey of keys) {
    const key = rawKey?.trim()
    if (!key) {
      continue
    }
    let bucket = observedMemoryReadsByKey.get(key)
    if (!bucket) {
      if (observedMemoryReadsByKey.size >= MAX_OBSERVED_KEYS) {
        const oldest = observedMemoryReadsByKey.keys().next().value
        if (oldest !== undefined) {
          observedMemoryReadsByKey.delete(oldest)
        }
      }
      bucket = new Set<string>()
      observedMemoryReadsByKey.set(key, bucket)
    }
    if (bucket.size < MAX_PATHS_PER_KEY) {
      bucket.add(trimmed)
    }
  }
}

/** Consumes and returns observed memory paths read during an ask/session. */
export function consumeObservedMemoryReadPaths(
  keys: readonly (string | null | undefined)[]
): string[] {
  const merged = new Set<string>()
  for (const rawKey of keys) {
    const key = rawKey?.trim()
    if (!key) {
      continue
    }
    const bucket = observedMemoryReadsByKey.get(key)
    if (bucket) {
      for (const p of bucket) {
        merged.add(p)
      }
      observedMemoryReadsByKey.delete(key)
    }
  }
  return [...merged]
}
