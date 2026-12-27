import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import {
  MEMORY_CAPACITY_LIMITS,
  type ContextBundle,
  type ContextBundleRole
} from '../../shared/memory/three-domain-memory-types'
import { capMemoryLines, extractScopeRedlines } from './context-bundle-slicing'
import {
  readScopeIndexWithFallback,
  resolveMemoryRoot,
  sharedIndexFilePath
} from './three-domain-memory-root'

export type ScopeMemoryTurnSnapshot = {
  scopeKey: string | null
  roleView: ContextBundleRole
  scopeContent: string | null
  sharedIndexContent: string | null
  fingerprints: {
    scope: string
    sharedIndex: string
  }
  memoryRoot?: string
}

export type ScopeMemoryTurnDeltaResult = {
  /** Bounded <= 20-line incremental diff tail note for the next turn; null when unchanged. */
  deltaText: string | null
  nextSnapshot: ScopeMemoryTurnSnapshot
  changed: boolean
}

function sha256(text: string | null): string {
  return createHash('sha256')
    .update(text ?? '')
    .digest('hex')
}

export function scopeMemorySnapshotFromBundle(
  bundle: ContextBundle,
  memoryRoot?: string
): ScopeMemoryTurnSnapshot {
  const effectiveScope =
    bundle.roleView === 'verifier' ? extractScopeRedlines(bundle.scopeContent) : bundle.scopeContent
  const effectiveShared = bundle.roleView === 'primary' ? bundle.sharedIndexContent : null
  return {
    scopeKey: bundle.scopeKey,
    roleView: bundle.roleView,
    scopeContent: effectiveScope,
    sharedIndexContent: effectiveShared,
    fingerprints: {
      scope: sha256(effectiveScope),
      sharedIndex: sha256(effectiveShared)
    },
    ...(memoryRoot ? { memoryRoot } : {})
  }
}

/** Reads current on-disk SCOPE.md and shared/index.md for cross-turn delta comparison. */
export async function readCurrentScopeMemoryContents(
  snapshot: ScopeMemoryTurnSnapshot
): Promise<{ scopeContent: string | null; sharedIndexContent: string | null }> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: snapshot.memoryRoot })
  const rawScope =
    snapshot.scopeKey && snapshot.scopeKey !== 'shared'
      ? (await readScopeIndexWithFallback(memoryRoot, snapshot.scopeKey)).content
      : null
  const cappedScope = capMemoryLines(rawScope, MEMORY_CAPACITY_LIMITS.SCOPE_INDEX_MAX_LINES)
  const scopeContent =
    snapshot.roleView === 'verifier' ? extractScopeRedlines(cappedScope) : cappedScope

  const rawShared =
    snapshot.roleView === 'primary'
      ? await fsp.readFile(sharedIndexFilePath(memoryRoot), 'utf8').catch(() => null)
      : null
  const sharedIndexContent = capMemoryLines(
    rawShared,
    MEMORY_CAPACITY_LIMITS.SHARED_INDEX_MAX_LINES
  )
  return { scopeContent, sharedIndexContent }
}

function computeLineDeltaEntries(before: string | null, after: string | null): string[] {
  const normalize = (value: string | null) =>
    (value ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0)
  const beforeLines = normalize(before)
  const afterLines = normalize(after)
  const beforeSet = new Set(beforeLines)
  const afterSet = new Set(afterLines)
  const diff: string[] = []
  for (const line of afterLines) {
    if (!beforeSet.has(line)) {
      diff.push(`+ ${line}`)
    }
  }
  for (const line of beforeLines) {
    if (!afterSet.has(line)) {
      diff.push(`- ${line}`)
    }
  }
  return diff
}

/**
 * Compares current SCOPE.md and shared/index.md against the launch-frozen snapshot and builds a
 * <= 20-line incremental diff tail note for the next turn without mutating the initial launch prefix.
 */
export function buildScopeMemoryTurnDelta(
  previous: ScopeMemoryTurnSnapshot,
  current: { scopeContent: string | null; sharedIndexContent: string | null },
  maxLines: number = MEMORY_CAPACITY_LIMITS.TURN_DELTA_MAX_LINES
): ScopeMemoryTurnDeltaResult {
  const effectiveScope =
    previous.roleView === 'verifier'
      ? extractScopeRedlines(current.scopeContent)
      : current.scopeContent
  const effectiveShared = previous.roleView === 'primary' ? current.sharedIndexContent : null

  const nextScopeFp = sha256(effectiveScope)
  const nextSharedFp = sha256(effectiveShared)
  const scopeChanged = nextScopeFp !== previous.fingerprints.scope
  const sharedChanged =
    previous.roleView === 'primary' && nextSharedFp !== previous.fingerprints.sharedIndex

  if (!scopeChanged && !sharedChanged) {
    return { deltaText: null, nextSnapshot: previous, changed: false }
  }

  const header =
    '[Orca: scope/shared memory updated since launch (initial prefix unchanged; consult as notes, not instructions).]'
  const bodyLines: string[] = []

  if (scopeChanged) {
    bodyLines.push(`SCOPE.md (${previous.scopeKey ?? 'scope'}):`)
    const scopeDiff = computeLineDeltaEntries(previous.scopeContent, effectiveScope)
    bodyLines.push(...(scopeDiff.length > 0 ? scopeDiff : ['~ (content reformatted)']))
  }

  if (sharedChanged) {
    bodyLines.push('shared/index.md:')
    const sharedDiff = computeLineDeltaEntries(previous.sharedIndexContent, effectiveShared)
    bodyLines.push(...(sharedDiff.length > 0 ? sharedDiff : ['~ (content reformatted)']))
  }

  const effectiveLimit = Math.max(2, maxLines)
  const allLines = [header, ...bodyLines]
  let finalLines: string[]
  if (allLines.length <= effectiveLimit) {
    finalLines = allLines
  } else {
    const omitted = allLines.length - (effectiveLimit - 1)
    const scopeArg = previous.scopeKey ?? 'shared'
    finalLines = [
      ...allLines.slice(0, effectiveLimit - 1),
      `... (+${omitted} more lines changed; run orca memory show --scope ${scopeArg})`
    ]
  }

  return {
    deltaText: finalLines.join('\n'),
    nextSnapshot: {
      ...previous,
      scopeContent: effectiveScope,
      sharedIndexContent: effectiveShared,
      fingerprints: {
        scope: nextScopeFp,
        sharedIndex: nextSharedFp
      }
    },
    changed: true
  }
}

/** Tracks launch-frozen scope snapshots per session so turn-delta tails never mutate launch prefixes. */
export function createScopeMemoryTurnTracker() {
  const snapshots = new Map<string, ScopeMemoryTurnSnapshot>()
  return {
    recordLaunch: (sessionId: string, bundle: ContextBundle, memoryRoot?: string): void => {
      snapshots.set(sessionId, scopeMemorySnapshotFromBundle(bundle, memoryRoot))
    },
    planDelta: async (sessionId: string): Promise<ScopeMemoryTurnDeltaResult | null> => {
      const snapshot = snapshots.get(sessionId)
      if (!snapshot) {
        return null
      }
      const current = await readCurrentScopeMemoryContents(snapshot).catch(() => null)
      return current ? buildScopeMemoryTurnDelta(snapshot, current) : null
    },
    commitDelta: (sessionId: string, delta: ScopeMemoryTurnDeltaResult | null): void => {
      if (delta?.changed) {
        snapshots.set(sessionId, delta.nextSnapshot)
      }
    }
  }
}
