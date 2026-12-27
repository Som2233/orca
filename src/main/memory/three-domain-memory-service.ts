import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { textLineCount } from '../../shared/bots/bot-text-scan'
import type {
  MemorySearchMatch,
  MemorySearchResult,
  MemoryShowResult
} from '../../shared/memory/three-domain-memory-types'
import type { MemorySearchInput, MemoryShowInput } from '../../shared/rpc-contract/memory-params'
import { InvalidArgumentError } from '../runtime/rpc/rpc-argument-errors'
import {
  assertContainedMemoryPath,
  assertValidScopeKey,
  legacyProjectCandidates,
  readScopeIndexWithFallback,
  resolveBoundedMemoryPage,
  resolveMemoryRoot,
  scopeWikiDirectory,
  sharedDirectory,
  sharedIndexFilePath,
  toPosixRelative
} from './three-domain-memory-root'

export {
  querySessionTaintedExternal,
  writeThreeDomainMemoryNote,
  type MemoryNoteWriterOptions as MemoryServiceOptions
} from './three-domain-memory-note-writer'
export { getThreeDomainMemoryStatus } from './three-domain-memory-status'

const SHARED_SEARCH_SUBDIRS = ['workflows', 'pitfalls', 'patterns'] as const
const DEFAULT_MAX_SEARCH_MATCHES = 50

function lineCountOf(content: string | null): number {
  return content && content.length > 0 ? textLineCount(content) : 0
}

export async function showThreeDomainMemory(
  params: MemoryShowInput,
  options?: { memoryRoot?: string }
): Promise<MemoryShowResult> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options?.memoryRoot })
  const scope = assertValidScopeKey(params.scope)
  const readResult = params.page
    ? await resolveBoundedMemoryPage(memoryRoot, scope, params.page)
    : await readScopeIndexWithFallback(memoryRoot, scope)
  return {
    scope,
    resolvedPath: readResult.resolvedPath,
    relativePath: readResult.relativePath,
    legacyFallback: readResult.legacyFallback,
    exists: readResult.exists,
    content: readResult.content,
    lineCount: lineCountOf(readResult.content)
  }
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

async function collectSearchTargetFiles(
  memoryRoot: string,
  scope: string,
  includeShared: boolean
): Promise<{ scope: string; filePath: string }[]> {
  const targets: { scope: string; filePath: string }[] = []
  const seen = new Set<string>()
  const pushFile = (entryScope: string, filePath: string) => {
    const key = filePath.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      targets.push({ scope: entryScope, filePath })
    }
  }

  if (scope !== 'shared') {
    const scopeIndex = await readScopeIndexWithFallback(memoryRoot, scope)
    if (scopeIndex.exists) {
      pushFile(scope, scopeIndex.resolvedPath)
    }
    const primaryWikiFiles = await listMarkdownFilesShallow(
      scopeWikiDirectory(memoryRoot, scope),
      memoryRoot
    )
    if (primaryWikiFiles.length > 0) {
      for (const filePath of primaryWikiFiles) {
        pushFile(scope, filePath)
      }
    } else {
      for (const legacyDir of legacyProjectCandidates(memoryRoot, scope)) {
        const legacyWikiFiles = await listMarkdownFilesShallow(join(legacyDir, 'wiki'), memoryRoot)
        for (const filePath of legacyWikiFiles) {
          pushFile(scope, filePath)
        }
      }
    }
  }

  if (scope === 'shared' || includeShared) {
    const sharedIndex = sharedIndexFilePath(memoryRoot)
    const hasSharedIndex = await fsp.stat(sharedIndex).then(
      (stat) => stat.isFile(),
      () => false
    )
    if (hasSharedIndex) {
      pushFile('shared', sharedIndex)
    }
    const sharedRoot = sharedDirectory(memoryRoot)
    for (const sub of SHARED_SEARCH_SUBDIRS) {
      const files = await listMarkdownFilesShallow(join(sharedRoot, sub), memoryRoot)
      for (const filePath of files) {
        pushFile('shared', filePath)
      }
    }
  }

  return targets
}

/**
 * Bounded search strictly within the requested scope (`SCOPE.md` + `wiki/`) and/or
 * `shared/{index.md,workflows,pitfalls,patterns}` — never scans `archive/` or unrelated scopes.
 */
export async function searchThreeDomainMemory(
  params: MemorySearchInput,
  options?: { memoryRoot?: string }
): Promise<MemorySearchResult> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options?.memoryRoot })
  const scope = assertValidScopeKey(params.scope)
  const query = params.query.trim()
  if (!query) {
    throw new InvalidArgumentError('Search query cannot be empty.')
  }
  const needle = query.toLowerCase()
  const maxMatches = params.maxMatches ?? DEFAULT_MAX_SEARCH_MATCHES
  const includeShared = params.includeShared ?? true

  const targets = await collectSearchTargetFiles(memoryRoot, scope, includeShared)
  const matches: MemorySearchMatch[] = []
  let truncated = false

  for (const target of targets) {
    const content = await fsp.readFile(target.filePath, 'utf8').catch(() => null)
    if (content === null) {
      continue
    }
    const lines = content.replace(/\r\n/g, '\n').split('\n')
    const relativePath = toPosixRelative(memoryRoot, target.filePath)
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index]
      if (text.toLowerCase().includes(needle)) {
        if (matches.length >= maxMatches) {
          truncated = true
          break
        }
        matches.push({
          scope: target.scope,
          relativePath,
          line: index + 1,
          text: text.trimEnd()
        })
      }
    }
    if (truncated) {
      break
    }
  }

  return {
    scope,
    query,
    matches,
    scannedFiles: targets.length,
    truncated
  }
}
