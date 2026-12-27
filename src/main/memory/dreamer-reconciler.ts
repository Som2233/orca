// Dreamer Steps 1b-3: atomic snapshot freeze, source reconciliation, and 3-domain routing (SRC-33).
import * as fsp from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { containsSecretText } from '../../shared/bots/bot-text-scan'
import type { DreamReportDrop, MemoryNote } from '../../shared/memory/three-domain-memory-types'
import { listInboxFiles, parseMemoryNoteMarkdown } from './dreamer-precheck'
import {
  assertContainedMemoryPath,
  assertValidScopeKey,
  scopeDirectory,
  scopeInboxDirectory,
  sharedDirectory
} from './three-domain-memory-root'

export {
  discoverMemoryScopes,
  DREAMER_PRECHECK_MIN_NOTES,
  DREAMER_PRECHECK_STALE_MS,
  evaluateDreamerPrecheck,
  parseMemoryNoteMarkdown,
  type DreamerPrecheckResult
} from './dreamer-precheck'

export type ParsedInboxNote = {
  fileName: string
  originalScope: string
  routedScope: string
  frozenPath: string
  note: MemoryNote
  rawContent: string
  botMethodologySuggestion?: string
}

export function processingBatchDir(memoryRoot: string, scope: string, batchId: string): string {
  const safeScope = assertValidScopeKey(scope)
  if (safeScope === 'shared') {
    return assertContainedMemoryPath(
      memoryRoot,
      join(sharedDirectory(memoryRoot), 'candidates', 'processing', batchId)
    )
  }
  return assertContainedMemoryPath(
    memoryRoot,
    join(scopeDirectory(memoryRoot, safeScope), 'notes', 'processing', batchId)
  )
}

export function archiveBatchDir(memoryRoot: string, scope: string, batchId: string): string {
  const safeScope = assertValidScopeKey(scope)
  if (safeScope === 'shared') {
    return assertContainedMemoryPath(
      memoryRoot,
      join(sharedDirectory(memoryRoot), 'candidates', 'archive', batchId)
    )
  }
  return assertContainedMemoryPath(
    memoryRoot,
    join(scopeDirectory(memoryRoot, safeScope), 'notes', 'archive', batchId)
  )
}

/** Step 1b: Atomic snapshot freeze (`inbox/*.md` -> `processing/<batchId>/`). In observe mode, reads in-place without moving. */
export async function freezeInboxNotes(options: {
  memoryRoot: string
  scopes: readonly string[]
  batchId: string
  observeOnly: boolean
}): Promise<ParsedInboxNote[]> {
  const frozen: ParsedInboxNote[] = []
  for (const scope of options.scopes) {
    const inboxDir = scopeInboxDirectory(options.memoryRoot, scope)
    const files = await listInboxFiles(inboxDir)
    if (files.length === 0) {
      continue
    }
    const targetDir = options.observeOnly
      ? inboxDir
      : processingBatchDir(options.memoryRoot, scope, options.batchId)
    if (!options.observeOnly) {
      await fsp.mkdir(targetDir, { recursive: true })
    }
    for (const filePath of files) {
      const fileName = basename(filePath)
      const destPath = options.observeOnly ? filePath : join(targetDir, fileName)
      if (!options.observeOnly) {
        await fsp.rename(filePath, destPath)
      }
      const rawContent = await fsp.readFile(destPath, 'utf8').catch(() => '')
      const parsed = parseMemoryNoteMarkdown(rawContent, scope)
      if (!parsed) {
        continue
      }
      frozen.push({
        fileName,
        originalScope: scope,
        routedScope: scope,
        frozenPath: destPath,
        note: parsed,
        rawContent
      })
    }
  }
  return frozen
}

const PATH_REF_PATTERN = /\b(?:path|file|script):([^\s,\])]+)/gi
const BACKTICK_SCRIPT_PATTERN =
  /`((?:scripts|src|config)\/[A-Za-z0-9._/-]+\.(?:ts|tsx|js|mjs|ps1|sh|py|json))`/g

function extractReferencedPaths(note: MemoryNote): string[] {
  const refs = new Set<string>()
  for (const entry of note.source) {
    const lower = entry.toLowerCase()
    if (lower.startsWith('path:') || lower.startsWith('file:') || lower.startsWith('script:')) {
      const value = entry.slice(entry.indexOf(':') + 1).trim()
      if (value) {
        refs.add(value)
      }
    }
  }
  for (const match of note.body.matchAll(PATH_REF_PATTERN)) {
    if (match[1]) {
      refs.add(match[1].trim())
    }
  }
  for (const match of note.body.matchAll(BACKTICK_SCRIPT_PATTERN)) {
    if (match[1]) {
      refs.add(match[1].trim())
    }
  }
  return [...refs]
}

async function pathExists(candidate: string, repoRoot?: string): Promise<boolean> {
  const target = isAbsolute(candidate) ? candidate : repoRoot ? resolve(repoRoot, candidate) : null
  if (!target) {
    return true
  }
  return fsp
    .stat(target)
    .then(() => true)
    .catch(() => false)
}

/** Step 2 & 3: Source reconciliation (expired/missing refs) + 3-domain routing correction. */
export async function reconcileAndRouteNotes(options: {
  notes: readonly ParsedInboxNote[]
  nowMs: number
  repoRootsByScope?: Readonly<Record<string, string>>
  existingItemNumbers?: ReadonlySet<number>
}): Promise<{ kept: ParsedInboxNote[]; drops: DreamReportDrop[] }> {
  const kept: ParsedInboxNote[] = []
  const drops: DreamReportDrop[] = []

  for (const item of options.notes) {
    if (
      containsSecretText(item.rawContent) ||
      containsSecretText(item.note.body) ||
      item.note.source.some((src) => containsSecretText(src))
    ) {
      drops.push({
        noteFile: item.fileName,
        reason: 'Dropped secret-bearing note before L2/L3 merge (content redacted)'
      })
      continue
    }

    if (item.note.expires) {
      const expiresMs = Date.parse(item.note.expires)
      if (Number.isFinite(expiresMs) && expiresMs < options.nowMs) {
        drops.push({ noteFile: item.fileName, reason: `Expired on ${item.note.expires}` })
        continue
      }
    }

    if (options.existingItemNumbers) {
      let missingItem: number | null = null
      for (const src of item.note.source) {
        const m = /^item:(\d+)$/.exec(src)
        if (m && !options.existingItemNumbers.has(Number(m[1]))) {
          missingItem = Number(m[1])
          break
        }
      }
      if (missingItem !== null) {
        drops.push({
          noteFile: item.fileName,
          reason: `Referenced item:${missingItem} no longer exists`
        })
        continue
      }
    }

    const repoRoot = options.repoRootsByScope?.[item.originalScope]
    let missingPath: string | null = null
    for (const ref of extractReferencedPaths(item.note)) {
      if (!(await pathExists(ref, repoRoot))) {
        missingPath = ref
        break
      }
    }
    if (missingPath !== null) {
      drops.push({
        noteFile: item.fileName,
        reason: `Referenced path "${missingPath}" no longer exists`
      })
      continue
    }

    let routedScope = item.originalScope
    let botMethodologySuggestion: string | undefined
    const bodyLower = item.note.body.toLowerCase()
    if (
      item.note.kind === 'workflow-candidate' ||
      (item.originalScope !== 'shared' &&
        (bodyLower.includes('cross-project') || bodyLower.includes('all scopes')))
    ) {
      routedScope = 'shared'
    } else if (
      item.note.kind === 'preference' &&
      (bodyLower.includes('soul.md') || bodyLower.includes('bot persona'))
    ) {
      botMethodologySuggestion = `Route persona/methodology note "${item.fileName}" to bot SOUL/MEMORY review`
    }

    kept.push({
      ...item,
      routedScope,
      ...(botMethodologySuggestion ? { botMethodologySuggestion } : {})
    })
  }

  return { kept, drops }
}
