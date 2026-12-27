import { randomBytes } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { containsSecretText, textLineCount } from '../../shared/bots/bot-text-scan'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  MEMORY_CAPACITY_LIMITS,
  type MemoryNoteResult,
  type MemoryTrustLevel
} from '../../shared/memory/three-domain-memory-types'
import type { MemoryNoteInput } from '../../shared/rpc-contract/memory-params'
import { isPlainRecord } from '../../shared/validation/plain-record'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { InvalidArgumentError } from '../runtime/rpc/rpc-argument-errors'
import {
  assertContainedMemoryPath,
  assertValidScopeKey,
  resolveMemoryRoot,
  scopeInboxDirectory,
  toPosixRelative
} from './three-domain-memory-root'

export type MemoryNoteWriterOptions = {
  memoryRoot?: string
  db?: OrchestrationDb | null
  callerSessionId?: string | null
  ignoreParamCallerSessionId?: boolean
  now?: Date
}

type WatchdogLeaseTaintRow = {
  ask_id: string
  dispatch_id: string | null
  orca_session_id: string | null
  tainted_external: number
}

function parseWatchdogLeaseTaintRow(value: unknown): WatchdogLeaseTaintRow | null {
  if (!isPlainRecord(value) || typeof value.ask_id !== 'string') {
    return null
  }
  return {
    ask_id: value.ask_id,
    dispatch_id: typeof value.dispatch_id === 'string' ? value.dispatch_id : null,
    orca_session_id: typeof value.orca_session_id === 'string' ? value.orca_session_id : null,
    tainted_external: Number(value.tainted_external ?? 0)
  }
}

type LeaseContextLookup = {
  taintedExternal: boolean
  dispatchId: string | null
  askId: string | null
  runId: string | null
  orcaSessionId: string | null
}

function lineCountOf(content: string | null): number {
  return content && content.length > 0 ? textLineCount(content) : 0
}

/**
 * Queries Wave 1A `cross_bot_watchdog_leases.tainted_external` and lease provenance metadata
 * in SQLite for the calling session/dispatch/ask.
 */
export function querySessionTaintedExternal(
  db: OrchestrationDb | null | undefined,
  lookup: {
    orcaSessionId?: string | null
    dispatchId?: string | null
    askId?: string | null
  }
): LeaseContextLookup {
  const rawSessionId = lookup.orcaSessionId?.trim() || null
  const sessionId = rawSessionId?.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? rawSessionId.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : rawSessionId
  const prefixedSessionId = sessionId ? `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}` : null
  const dispatchId = lookup.dispatchId?.trim() || null
  const askId = lookup.askId?.trim() || null
  if (!db || (!sessionId && !dispatchId && !askId)) {
    return {
      taintedExternal: false,
      dispatchId,
      askId,
      runId: null,
      orcaSessionId: sessionId
    }
  }

  const rawRows: unknown[] = db.db
    .prepare(
      `SELECT ask_id, dispatch_id, orca_session_id, tainted_external
       FROM cross_bot_watchdog_leases
       WHERE (? IS NOT NULL AND (orca_session_id = ? OR target_chat_id = ? OR target_chat_id = ?))
          OR (? IS NOT NULL AND dispatch_id = ?)
          OR (? IS NOT NULL AND ask_id = ?)
       ORDER BY tainted_external DESC, updated_at DESC
       LIMIT 10`
    )
    .all(sessionId, sessionId, sessionId, prefixedSessionId, dispatchId, dispatchId, askId, askId)
  const leaseRows = rawRows
    .map(parseWatchdogLeaseTaintRow)
    .filter((row): row is WatchdogLeaseTaintRow => row !== null)

  const taintedExternal = leaseRows.some((row) => Number(row.tainted_external) === 1)
  const latest = leaseRows[0]
  const resolvedDispatchId = dispatchId ?? latest?.dispatch_id ?? null
  const resolvedAskId = askId ?? latest?.ask_id ?? null
  const resolvedSessionId = sessionId ?? latest?.orca_session_id ?? null
  const dispatchRow = resolvedDispatchId ? db.getDispatchContextById(resolvedDispatchId) : undefined

  return {
    taintedExternal,
    dispatchId: resolvedDispatchId,
    askId: resolvedAskId,
    runId: dispatchRow?.run_id ?? null,
    orcaSessionId: resolvedSessionId
  }
}

function formatUtcTimestampSlug(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
}

function buildAuthoritativeSources(
  params: MemoryNoteInput,
  leaseCtx: LeaseContextLookup
): string[] {
  const sources: string[] = []
  const seen = new Set<string>()
  const add = (entry: string | null | undefined) => {
    const trimmed = entry?.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      sources.push(trimmed)
    }
  }
  const runId = leaseCtx.runId ?? params.runId?.trim() ?? null
  if (runId) {
    add(`run:${runId}`)
  }
  if (leaseCtx.dispatchId) {
    add(`dispatch:${leaseCtx.dispatchId}`)
  }
  if (leaseCtx.askId) {
    add(`ask:${leaseCtx.askId}`)
  }
  if (params.itemNumber !== undefined) {
    add(`item:${params.itemNumber}`)
  }
  if (leaseCtx.orcaSessionId) {
    add(`session:${leaseCtx.orcaSessionId}`)
  }
  for (const extra of params.source ?? []) {
    add(extra)
  }
  if (sources.length === 0) {
    add('host:cli')
  }
  return sources
}

function serializeMemoryNoteMarkdown(input: {
  scope: string
  kind: MemoryNoteInput['kind']
  source: readonly string[]
  trust: MemoryTrustLevel
  pinned: boolean
  expires?: string
  roles?: readonly string[]
  body: string
}): string {
  const scopeField = input.scope === 'shared' ? 'shared' : `scope:${input.scope}`
  const headerLines = [
    '---',
    `scope: ${scopeField}`,
    `kind: ${input.kind}`,
    `source: [${input.source.join(', ')}]`,
    `trust: ${input.trust}`,
    `pinned: ${input.pinned ? 'true' : 'false'}`
  ]
  if (input.expires) {
    headerLines.push(`expires: ${input.expires}`)
  }
  if (input.roles && input.roles.length > 0) {
    headerLines.push(`roles: [${input.roles.join(', ')}]`)
  }
  headerLines.push('---')
  return `${headerLines.join('\n')}\n${input.body.replace(/\r\n/g, '\n').trim()}\n`
}

/**
 * Single online memory write entry:
 * - rejects secrets via Orca's `looksSecret`
 * - enforces `<= 60` lines
 * - unconditionally overrides `trust` to `'external'` when SQLite `tainted_external === 1`
 * - stamps authentic `source` metadata from caller session / dispatch / run context
 * - writes atomically via `flag: 'wx'` (`O_CREAT | O_EXCL`)
 */
export async function writeThreeDomainMemoryNote(
  params: MemoryNoteInput,
  options: MemoryNoteWriterOptions = {}
): Promise<MemoryNoteResult> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options.memoryRoot })
  const scope = assertValidScopeKey(params.scope)
  const body = params.body.replace(/\r\n/g, '\n').trim()
  if (!body) {
    throw new InvalidArgumentError('Memory note body cannot be empty.')
  }
  if (containsSecretText(body)) {
    throw new InvalidArgumentError(
      'Memory note rejected: contains secret-like material (API key, token, password, cookie, or private key).'
    )
  }

  const effectiveSessionId = options.ignoreParamCallerSessionId
    ? (options.callerSessionId ?? null)
    : (options.callerSessionId ?? params.callerSessionId ?? null)
  const leaseCtx = querySessionTaintedExternal(options.db, {
    orcaSessionId: effectiveSessionId,
    dispatchId: params.dispatchId,
    askId: params.askId
  })

  const taintedOverride = leaseCtx.taintedExternal
  const trust: MemoryTrustLevel = taintedOverride ? 'external' : (params.trust ?? 'internal')
  const pinned = params.pinned === true
  const source = buildAuthoritativeSources(params, leaseCtx)

  const content = serializeMemoryNoteMarkdown({
    scope,
    kind: params.kind,
    source,
    trust,
    pinned,
    expires: params.expires,
    roles: params.roles,
    body
  })
  const lineCount = lineCountOf(content)
  if (lineCount > MEMORY_CAPACITY_LIMITS.INBOX_NOTE_MAX_LINES) {
    throw new InvalidArgumentError(
      `Memory note exceeds the ${MEMORY_CAPACITY_LIMITS.INBOX_NOTE_MAX_LINES}-line inbox limit (got ${lineCount} lines).`
    )
  }

  const inboxDir = scopeInboxDirectory(memoryRoot, scope)
  await fsp.mkdir(inboxDir, { recursive: true })
  const timestamp = formatUtcTimestampSlug(options.now ?? new Date())
  const actor = (params.actor?.trim() || 'agent').replace(/[^A-Za-z0-9._-]/g, '_')

  let notePath: string | null = null
  for (let seq = 1; seq <= 100; seq += 1) {
    const suffix = seq <= 99 ? String(seq) : randomBytes(4).toString('hex')
    const candidate = assertContainedMemoryPath(
      inboxDir,
      join(inboxDir, `${timestamp}-${actor}-${suffix}.md`)
    )
    try {
      await fsp.writeFile(candidate, content, { encoding: 'utf8', flag: 'wx' })
      notePath = candidate
      break
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EEXIST') {
        continue
      }
      throw error
    }
  }
  if (!notePath) {
    throw new Error('Failed to allocate a unique atomic inbox note filename.')
  }

  return {
    scope,
    notePath,
    relativePath: toPosixRelative(memoryRoot, notePath),
    trust,
    taintedOverride,
    source,
    pinned,
    lineCount
  }
}
