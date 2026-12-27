import * as fsp from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isValidMemoryScopeKey } from '../../shared/memory/three-domain-memory-types'
import { profileStateRoot, type ProfileStatePaths } from '../bots/profile-state-root'

export type ResolveMemoryRootOptions = {
  memoryRootOverride?: string
  profilePaths?: ProfileStatePaths
}

export type ScopeMetadataRecord = {
  scopeKey?: string
  repoKey?: string
  orcaRepoId?: string
  projectId?: string
  accountId?: string
  name?: string
  remotes?: string[]
  paths?: Record<string, string>
}

export type ScopeFileReadResult = {
  exists: boolean
  content: string | null
  resolvedPath: string
  relativePath: string
  legacyFallback: boolean
}

const FORBIDDEN_PAGE_SEGMENTS = new Set(['archive', 'processing', '.git', '_meta', '..', '.'])
const ALLOWED_SHARED_SUBDIRS = new Set(['workflows', 'pitfalls', 'patterns'])

/** Resolves `~/.orca/memory` anchored to Orca's `profileStateRoot()` (with optional test override). */
export function resolveMemoryRoot(options?: ResolveMemoryRootOptions): string {
  if (options?.memoryRootOverride && options.memoryRootOverride.trim().length > 0) {
    return resolve(options.memoryRootOverride)
  }
  return join(profileStateRoot(options?.profilePaths), 'memory')
}

export function assertValidScopeKey(scopeKey: string): string {
  const trimmed = scopeKey.trim()
  if (!isValidMemoryScopeKey(trimmed)) {
    throw new Error(`Invalid memory scope key: "${scopeKey}"`)
  }
  return trimmed
}

/** Ensures `targetPath` stays strictly inside `baseDir` (or equals `baseDir`) cross-platform. */
export function assertContainedMemoryPath(baseDir: string, targetPath: string): string {
  const resolvedBase = resolve(baseDir)
  const resolvedTarget = resolve(targetPath)
  const comparableBase = normalizeRuntimePathForComparison(resolvedBase)
  const comparableTarget = normalizeRuntimePathForComparison(resolvedTarget)
  const rel = relative(comparableBase, comparableTarget)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Memory path escapes root boundary: "${targetPath}"`)
  }
  return resolvedTarget
}

async function assertRealpathContainedIfExists(baseDir: string, targetPath: string): Promise<void> {
  const realBase = await fsp.realpath(baseDir).catch(() => null)
  const realTarget = await fsp.realpath(targetPath).catch(() => null)
  if (realBase && realTarget) {
    assertContainedMemoryPath(realBase, realTarget)
  }
}

export function toPosixRelative(baseDir: string, targetPath: string): string {
  return relative(resolve(baseDir), resolve(targetPath)).replace(/\\/g, '/')
}

export function scopeDirectory(memoryRoot: string, scopeKey: string): string {
  const safeKey = assertValidScopeKey(scopeKey)
  if (safeKey === 'shared') {
    return sharedDirectory(memoryRoot)
  }
  return assertContainedMemoryPath(join(memoryRoot, 'scopes'), join(memoryRoot, 'scopes', safeKey))
}

export function legacyProjectCandidates(memoryRoot: string, scopeKey: string): string[] {
  const safeKey = assertValidScopeKey(scopeKey)
  if (safeKey === 'shared') {
    return []
  }
  const projectsRoot = join(memoryRoot, 'projects')
  const keys = [safeKey]
  if (safeKey.startsWith('repo-') && safeKey.length > 5) {
    keys.push(safeKey.slice(5))
  }
  return keys.map((key) => assertContainedMemoryPath(projectsRoot, join(projectsRoot, key)))
}

export function sharedDirectory(memoryRoot: string): string {
  return assertContainedMemoryPath(memoryRoot, join(memoryRoot, 'shared'))
}

export function sharedIndexFilePath(memoryRoot: string): string {
  return assertContainedMemoryPath(memoryRoot, join(memoryRoot, 'shared', 'index.md'))
}

export function memoryMetaDirectory(memoryRoot: string): string {
  return assertContainedMemoryPath(memoryRoot, join(memoryRoot, '_meta'))
}

export function scopeInboxDirectory(memoryRoot: string, scopeKey: string): string {
  const safeKey = assertValidScopeKey(scopeKey)
  if (safeKey === 'shared') {
    return assertContainedMemoryPath(memoryRoot, join(memoryRoot, 'shared', 'candidates', 'inbox'))
  }
  return assertContainedMemoryPath(
    memoryRoot,
    join(scopeDirectory(memoryRoot, safeKey), 'notes', 'inbox')
  )
}

export function scopeWikiDirectory(memoryRoot: string, scopeKey: string): string {
  const safeKey = assertValidScopeKey(scopeKey)
  return assertContainedMemoryPath(memoryRoot, join(scopeDirectory(memoryRoot, safeKey), 'wiki'))
}

/** Reads `scopes/<scopeKey>/SCOPE.md`, falling back transparently to legacy `projects/<repoKey>/PROJECT.md`. */
export async function readScopeIndexWithFallback(
  memoryRoot: string,
  scopeKey: string
): Promise<ScopeFileReadResult> {
  const safeKey = assertValidScopeKey(scopeKey)
  if (safeKey === 'shared') {
    const sharedPath = sharedIndexFilePath(memoryRoot)
    const content = await fsp.readFile(sharedPath, 'utf8').catch(() => null)
    return {
      exists: content !== null,
      content,
      resolvedPath: sharedPath,
      relativePath: toPosixRelative(memoryRoot, sharedPath),
      legacyFallback: false
    }
  }
  const primaryPath = assertContainedMemoryPath(
    memoryRoot,
    join(scopeDirectory(memoryRoot, safeKey), 'SCOPE.md')
  )
  await assertRealpathContainedIfExists(memoryRoot, primaryPath)
  const primaryContent = await fsp.readFile(primaryPath, 'utf8').catch(() => null)
  if (primaryContent !== null) {
    return {
      exists: true,
      content: primaryContent,
      resolvedPath: primaryPath,
      relativePath: toPosixRelative(memoryRoot, primaryPath),
      legacyFallback: false
    }
  }
  for (const legacyDir of legacyProjectCandidates(memoryRoot, safeKey)) {
    const legacyPath = assertContainedMemoryPath(memoryRoot, join(legacyDir, 'PROJECT.md'))
    await assertRealpathContainedIfExists(memoryRoot, legacyPath)
    const legacyContent = await fsp.readFile(legacyPath, 'utf8').catch(() => null)
    if (legacyContent !== null) {
      return {
        exists: true,
        content: legacyContent,
        resolvedPath: legacyPath,
        relativePath: toPosixRelative(memoryRoot, legacyPath),
        legacyFallback: true
      }
    }
  }
  return {
    exists: false,
    content: null,
    resolvedPath: primaryPath,
    relativePath: toPosixRelative(memoryRoot, primaryPath),
    legacyFallback: false
  }
}

/** Reads `scopes/<scopeKey>/scope.json`, falling back transparently to legacy `projects/<repoKey>/repo.json`. */
export async function readScopeMetadataWithFallback(
  memoryRoot: string,
  scopeKey: string
): Promise<{
  metadata: ScopeMetadataRecord | null
  resolvedPath: string | null
  legacyFallback: boolean
}> {
  const safeKey = assertValidScopeKey(scopeKey)
  if (safeKey === 'shared') {
    return { metadata: null, resolvedPath: null, legacyFallback: false }
  }
  const candidates: { filePath: string; legacy: boolean }[] = [
    {
      filePath: assertContainedMemoryPath(
        memoryRoot,
        join(scopeDirectory(memoryRoot, safeKey), 'scope.json')
      ),
      legacy: false
    },
    ...legacyProjectCandidates(memoryRoot, safeKey).map((dir) => ({
      filePath: assertContainedMemoryPath(memoryRoot, join(dir, 'repo.json')),
      legacy: true
    }))
  ]
  for (const candidate of candidates) {
    await assertRealpathContainedIfExists(memoryRoot, candidate.filePath)
    const raw = await fsp.readFile(candidate.filePath, 'utf8').catch(() => null)
    if (raw === null) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          metadata: parsed as ScopeMetadataRecord,
          resolvedPath: candidate.filePath,
          legacyFallback: candidate.legacy
        }
      }
    } catch {
      return { metadata: null, resolvedPath: candidate.filePath, legacyFallback: candidate.legacy }
    }
  }
  return { metadata: null, resolvedPath: null, legacyFallback: false }
}

function normalizeBoundedPageSegments(page: string): string[] {
  const normalized = page.trim().replace(/\\/g, '/')
  if (
    !normalized ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.includes('\0')
  ) {
    throw new Error(`Invalid memory page path: "${page}"`)
  }
  const segments = normalized.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0 || segments.length > 4) {
    throw new Error(`Invalid memory page path: "${page}"`)
  }
  for (const segment of segments) {
    if (FORBIDDEN_PAGE_SEGMENTS.has(segment.toLowerCase()) || segment.includes('..')) {
      throw new Error(`Disallowed memory page path segment "${segment}" in "${page}"`)
    }
  }
  const last = segments.at(-1)
  if (last && !last.endsWith('.md')) {
    segments[segments.length - 1] = `${last}.md`
  }
  return segments
}

async function readContainedMemoryFile(
  memoryRoot: string,
  baseDir: string,
  segments: readonly string[],
  legacyFallback: boolean
): Promise<ScopeFileReadResult> {
  const targetPath = assertContainedMemoryPath(baseDir, join(baseDir, ...segments))
  await assertRealpathContainedIfExists(memoryRoot, targetPath)
  const content = await fsp.readFile(targetPath, 'utf8').catch(() => null)
  return {
    exists: content !== null,
    content,
    resolvedPath: targetPath,
    relativePath: toPosixRelative(memoryRoot, targetPath),
    legacyFallback
  }
}

/** Resolves a bounded L2/L3 page inside a scope (`wiki/` or index) or `shared/`, rejecting traversal and `archive/`. */
export async function resolveBoundedMemoryPage(
  memoryRoot: string,
  scopeKey: string,
  page: string
): Promise<ScopeFileReadResult> {
  const safeKey = assertValidScopeKey(scopeKey)
  const segments = normalizeBoundedPageSegments(page)
  const rel = segments.join('/')

  if (safeKey === 'shared') {
    if (rel !== 'index.md' && !ALLOWED_SHARED_SUBDIRS.has(segments[0])) {
      throw new Error(
        `Shared memory page must be index.md or under workflows/, pitfalls/, or patterns/: "${page}"`
      )
    }
    return readContainedMemoryFile(memoryRoot, sharedDirectory(memoryRoot), segments, false)
  }

  if (rel === 'SCOPE.md' || rel === 'PROJECT.md') {
    return readScopeIndexWithFallback(memoryRoot, safeKey)
  }
  if (segments[0] !== 'wiki' || segments.length < 2) {
    throw new Error(`Scope memory page must be SCOPE.md or under wiki/: "${page}"`)
  }

  const primary = await readContainedMemoryFile(
    memoryRoot,
    scopeDirectory(memoryRoot, safeKey),
    segments,
    false
  )
  if (primary.exists) {
    return primary
  }
  for (const legacyDir of legacyProjectCandidates(memoryRoot, safeKey)) {
    const legacy = await readContainedMemoryFile(memoryRoot, legacyDir, segments, true)
    if (legacy.exists) {
      return legacy
    }
  }
  return primary
}
