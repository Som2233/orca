import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import {
  MEMORY_NOTE_KINDS,
  MEMORY_TRUST_LEVELS,
  type MemoryNoteKind,
  type MemoryNoteResult,
  type MemorySearchResult,
  type MemoryShowResult,
  type MemoryStatusResult,
  type MemoryTrustLevel
} from '#shared/memory/three-domain-memory-types'
import {
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export function formatMemoryShow(result: MemoryShowResult): string {
  if (!result.exists || result.content === null) {
    return `No memory file found at ${result.relativePath} (scope: ${result.scope}).`
  }
  const suffix = result.legacyFallback ? ' [legacy fallback]' : ''
  return `# ${result.relativePath} (${result.lineCount} lines)${suffix}\n\n${result.content}`
}

export function formatMemorySearch(result: MemorySearchResult): string {
  if (result.matches.length === 0) {
    return `No matches for "${result.query}" in scope ${result.scope} (${result.scannedFiles} files scanned).`
  }
  const lines = result.matches.map((match) => `${match.relativePath}:${match.line}: ${match.text}`)
  if (result.truncated) {
    lines.push(`(truncated at ${result.matches.length} matches)`)
  }
  return lines.join('\n')
}

export function formatMemoryNote(result: MemoryNoteResult): string {
  const overrideTag = result.taintedOverride ? ' [tainted_external -> external]' : ''
  return `Recorded memory note at ${result.relativePath} (trust=${result.trust}${overrideTag}, lines=${result.lineCount}, source=[${result.source.join(', ')}]).`
}

export function formatMemoryStatus(result: MemoryStatusResult): string {
  const lines = [
    `Memory root: ${result.memoryRoot}`,
    `Scope: ${result.scope}`,
    `SCOPE.md: ${result.scopeIndex.lines}/${result.scopeIndex.maxLines} lines${result.scopeIndex.legacyFallback ? ' (legacy PROJECT.md)' : ''}${result.scopeIndex.overLimit ? ' [OVER LIMIT]' : ''}`,
    `Scope wiki: ${result.scopeWiki.pages}/${result.scopeWiki.maxPages} pages${result.scopeWiki.overLimit ? ' [OVER LIMIT]' : ''}`,
    `shared/index.md: ${result.sharedIndex.lines}/${result.sharedIndex.maxLines} lines${result.sharedIndex.overLimit ? ' [OVER LIMIT]' : ''}`,
    `Inbox: scope=${result.inbox.scopeNotes}, shared=${result.inbox.sharedNotes}, pinned=${result.inbox.pinnedNotes}`,
    `Last dream: ${result.lastDreamAt ?? 'never'}`,
    `Dreamer lock: ${result.dreamerLock.present ? `active (pid=${result.dreamerLock.pid ?? 'unknown'})` : 'unlocked'}`
  ]
  return lines.join('\n')
}

function parsePositiveIntFlag(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
    throw new RuntimeClientError('invalid_argument', `--${flagName} must be a positive integer.`)
  }
  return Number(raw)
}

function isMemoryNoteKind(value: string): value is MemoryNoteKind {
  return MEMORY_NOTE_KINDS.some((candidate) => candidate === value)
}

function isMemoryTrustLevel(value: string): value is MemoryTrustLevel {
  return MEMORY_TRUST_LEVELS.some((candidate) => candidate === value)
}

export const MEMORY_HANDLERS: Record<string, CommandHandler> = {
  'memory show': async ({ flags, client, json }) => {
    const scope = getRequiredStringFlag(flags, 'scope')
    const page = getPresentStringFlag(flags, 'page')
    const result = await client.call<MemoryShowResult>('memory.show', {
      scope,
      ...(page ? { page } : {}),
      ...callerChat()
    })
    printResult(result, json, formatMemoryShow)
  },
  'memory search': async ({ flags, client, json }) => {
    const scope = getRequiredStringFlag(flags, 'scope')
    const query = getRequiredStringFlag(flags, 'query')
    const includeShared = flags.get('no-shared') !== true
    const maxMatches = parsePositiveIntFlag(
      getPresentStringFlag(flags, 'max-matches'),
      'max-matches'
    )
    const result = await client.call<MemorySearchResult>('memory.search', {
      scope,
      query,
      includeShared,
      ...(maxMatches !== undefined ? { maxMatches } : {}),
      ...callerChat()
    })
    printResult(result, json, formatMemorySearch)
  },
  'memory note': async ({ flags, client, cwd, json }) => {
    const scope = getRequiredStringFlag(flags, 'scope')
    const rawKind = getRequiredStringFlag(flags, 'kind')
    if (!isMemoryNoteKind(rawKind)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--kind must be one of: ${MEMORY_NOTE_KINDS.join(', ')}.`
      )
    }
    const kind: MemoryNoteKind = rawKind
    const inlineBody = getPresentStringFlag(flags, 'body')
    const bodyFile = getPresentStringFlag(flags, 'body-file')
    if (inlineBody && bodyFile) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --body or --body-file, not both.'
      )
    }
    let body = inlineBody
    if (!body && bodyFile) {
      const resolvedFile = resolve(cwd, bodyFile)
      try {
        body = await readFile(resolvedFile, 'utf8')
      } catch (error) {
        throw new RuntimeClientError(
          'invalid_argument',
          `Failed to read --body-file ${resolvedFile}: ${errorMessage(error)}`
        )
      }
    }
    if (!body || body.trim().length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Provide --body <text> or --body-file <path>.'
      )
    }

    const rawTrust = getPresentStringFlag(flags, 'trust')
    let trust: MemoryTrustLevel | undefined
    if (rawTrust !== undefined) {
      if (!isMemoryTrustLevel(rawTrust)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--trust must be one of: ${MEMORY_TRUST_LEVELS.join(', ')}.`
        )
      }
      trust = rawTrust
    }
    const roles = getRepeatedStringFlag(flags, 'role')
    const source = getRepeatedStringFlag(flags, 'source')
    const expires = getPresentStringFlag(flags, 'expires')
    const dispatchId = getPresentStringFlag(flags, 'dispatch') ?? process.env.ORCA_DISPATCH_ID
    const askId = getPresentStringFlag(flags, 'ask')
    const runId = getPresentStringFlag(flags, 'run') ?? process.env.ORCA_RUN_ID
    const itemNumber = parsePositiveIntFlag(getPresentStringFlag(flags, 'item'), 'item')
    const actor = getPresentStringFlag(flags, 'actor')

    const result = await client.call<MemoryNoteResult>('memory.note', {
      scope,
      kind,
      body,
      ...(trust ? { trust } : {}),
      pinned: flags.get('pinned') === true,
      ...(expires ? { expires } : {}),
      ...(roles.length > 0 ? { roles } : {}),
      ...(source.length > 0 ? { source } : {}),
      ...(dispatchId ? { dispatchId } : {}),
      ...(askId ? { askId } : {}),
      ...(runId ? { runId } : {}),
      ...(itemNumber !== undefined ? { itemNumber } : {}),
      ...(actor ? { actor } : {}),
      ...callerChat()
    })
    printResult(result, json, formatMemoryNote)
  },
  'memory status': async ({ flags, client, json }) => {
    const scope = getPresentStringFlag(flags, 'scope')
    const result = await client.call<MemoryStatusResult>('memory.status', {
      ...(scope ? { scope } : {}),
      ...callerChat()
    })
    printResult(result, json, formatMemoryStatus)
  }
}
