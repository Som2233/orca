// Dreamer Steps 4-6 orchestrator: per-scope L2/L3 merge, capacity/LFU enforcement, and 14d readd-guard (SRC-33).
import * as fsp from 'node:fs/promises'
import { basename, join } from 'node:path'
import { textLineCount } from '../../shared/bots/bot-text-scan'
import {
  MEMORY_CAPACITY_LIMITS,
  type DreamReportNeedsYouItem,
  type DreamReportWorkflowTransition
} from '../../shared/memory/three-domain-memory-types'
import { READD_GUARD_MS, linesToKeepOut } from '../bots/bot-memory-readd-guard'
import type { DomainMemoryHistoryEntry } from './domain-memory-history'
import {
  capLinesPreserveHeader,
  EXTERNAL_UNVERIFIED_BANNER,
  MAX_NEW_L3_LINES_PER_NIGHT,
  summarizeBullet,
  toReaddHistoryRows,
  topicForKind,
  type PlannedFileWrite
} from './dreamer-capacity-format'
import type { ParsedInboxNote } from './dreamer-reconciler'
import { planSharedDomainMerge } from './dreamer-shared-merge'
import {
  assertContainedMemoryPath,
  readScopeIndexWithFallback,
  scopeDirectory,
  scopeWikiDirectory,
  toPosixRelative
} from './three-domain-memory-root'

export {
  EXTERNAL_UNVERIFIED_BANNER,
  MAX_NEW_L3_LINES_PER_NIGHT,
  WORKFLOW_VERIFIED_MIN_DISTINCT_ITEMS,
  WORKFLOW_VERIFIED_MIN_SUCCESS,
  type PlannedFileWrite
} from './dreamer-capacity-format'

export type MergePlanResult = {
  writes: PlannedFileWrite[]
  removedIndexLinesByScope: Record<string, string[]>
  workflowTransitions: DreamReportWorkflowTransition[]
  needsYouItems: DreamReportNeedsYouItem[]
  mergedCount: number
  watermarks: {
    scopes: Record<string, { indexLines: number; wikiPages: number }>
    sharedIndexLines: number
  }
}

async function planSingleScopeMerge(options: {
  memoryRoot: string
  batchId: string
  scope: string
  scopeNotes: readonly ParsedInboxNote[]
  lfuScores: ReadonlyMap<string, number>
  history: readonly DomainMemoryHistoryEntry[]
  nowMs: number
}): Promise<{
  writes: PlannedFileWrite[]
  removedIndexLines: string[]
  needsYouItems: DreamReportNeedsYouItem[]
  watermark: { indexLines: number; wikiPages: number }
}> {
  const { memoryRoot, batchId, scope, scopeNotes, lfuScores, history, nowMs } = options
  const writes: PlannedFileWrite[] = []
  const needsYouItems: DreamReportNeedsYouItem[] = []
  const wikiDir = scopeWikiDirectory(memoryRoot, scope)
  const existingEntries = await fsp.readdir(wikiDir, { withFileTypes: true }).catch(() => [])
  const wikiPageSet = new Set(
    existingEntries.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name)
  )

  const byTopic = new Map<string, ParsedInboxNote[]>()
  for (const item of scopeNotes) {
    const topic = topicForKind(item.note.kind)
    const list = byTopic.get(topic) ?? []
    list.push(item)
    byTopic.set(topic, list)
  }

  const scopeIndexRead = await readScopeIndexWithFallback(memoryRoot, scope)
  const scopeIndexPath = assertContainedMemoryPath(
    memoryRoot,
    join(scopeDirectory(memoryRoot, scope), 'SCOPE.md')
  )
  const beforeIndex = scopeIndexRead.content
  const indexLines = beforeIndex
    ? beforeIndex.replace(/\r\n/g, '\n').split('\n')
    : [
        `# SCOPE: ${scope}`,
        '<!-- Maintained by Orca Unified Dreamer; [pinned] lines require owner approval -->',
        '',
        '## Redlines',
        '',
        '## Wiki Index'
      ]
  const existingPinnedLines = new Set(
    indexLines.filter((line) => line.includes('[pinned]')).map((line) => line.trim())
  )

  const proposedL3Additions: string[] = []
  for (const [topic, topicNotes] of byTopic.entries()) {
    const fileName = `${topic}.md`
    const effectiveFileName =
      wikiPageSet.has(fileName) || wikiPageSet.size < MEMORY_CAPACITY_LIMITS.SCOPE_WIKI_MAX_PAGES
        ? fileName
        : 'general.md'
    wikiPageSet.add(effectiveFileName)
    const wikiPath = assertContainedMemoryPath(memoryRoot, join(wikiDir, effectiveFileName))
    const beforeWiki = await fsp.readFile(wikiPath, 'utf8').catch(() => null)
    const baseLines = beforeWiki
      ? beforeWiki.replace(/\r\n/g, '\n').split('\n')
      : [`# ${scope} · ${basename(effectiveFileName, '.md')}`]
    if (
      topicNotes.some((entry) => entry.note.trust === 'external') &&
      !baseLines.includes(EXTERNAL_UNVERIFIED_BANNER)
    ) {
      baseLines.splice(1, 0, EXTERNAL_UNVERIFIED_BANNER)
    }

    for (const item of topicNotes) {
      const bullet = summarizeBullet(item)
      if (!baseLines.includes(bullet)) {
        baseLines.push(bullet)
      }
      if (item.note.trust === 'external') {
        needsYouItems.push({
          kind: 'external_promotion',
          summary: `External-trust note "${item.fileName}" quarantined in ${scope}/wiki/${effectiveFileName}; requires owner approval before L3 promotion`,
          ref: `${scope}/wiki/${effectiveFileName}`
        })
        continue
      }
      if (item.note.pinned) {
        const redlineCandidate = `- [pinned] ${bullet.replace(/^-\s*/, '')}`
        if (existingPinnedLines.size > 0 && !existingPinnedLines.has(redlineCandidate)) {
          needsYouItems.push({
            kind: 'pinned_change',
            summary: `Proposed [pinned] redline addition for ${scope}: ${redlineCandidate}`,
            ref: item.fileName
          })
        } else if (!indexLines.includes(redlineCandidate)) {
          proposedL3Additions.push(redlineCandidate)
        }
      } else {
        const stem = basename(effectiveFileName, '.md')
        const pointer = `- [[wiki/${stem}]] — ${bullet.replace(/^-\s*/, '').slice(0, 100)}`
        if (!indexLines.some((line) => line.includes(`[[wiki/${stem}]]`))) {
          proposedL3Additions.push(pointer)
        }
      }
    }

    baseLines.push(`<!-- dream:${batchId} -->`)
    const cappedWiki = capLinesPreserveHeader(
      baseLines,
      MEMORY_CAPACITY_LIMITS.SCOPE_WIKI_PAGE_MAX_LINES,
      lfuScores,
      `scopes/${scope}/`
    )
    const afterWiki = `${cappedWiki.kept.join('\n').trimEnd()}\n`
    if (afterWiki !== beforeWiki) {
      writes.push({
        scopeKey: scope,
        relativePath: toPosixRelative(memoryRoot, wikiPath),
        fullPath: wikiPath,
        layer: 'l2',
        beforeContent: beforeWiki,
        afterContent: afterWiki
      })
    }
  }

  const recentHistoryRows = toReaddHistoryRows(
    history.filter((entry) => entry.createdAt >= nowMs - READD_GUARD_MS)
  )
  const blockedReadds = new Set(linesToKeepOut(proposedL3Additions, recentHistoryRows, '', nowMs))
  const allowedAdditions = proposedL3Additions
    .filter((line) => !blockedReadds.has(line))
    .slice(0, MAX_NEW_L3_LINES_PER_NIGHT)

  const cappedIndex = capLinesPreserveHeader(
    [...indexLines, ...allowedAdditions],
    MEMORY_CAPACITY_LIMITS.SCOPE_INDEX_MAX_LINES,
    lfuScores,
    `scopes/${scope}/`
  )
  const afterIndex = `${cappedIndex.kept.join('\n').trimEnd()}\n`
  if (scopeNotes.length > 0 && afterIndex !== beforeIndex) {
    writes.push({
      scopeKey: scope,
      relativePath: toPosixRelative(memoryRoot, scopeIndexPath),
      fullPath: scopeIndexPath,
      layer: 'l3',
      beforeContent: beforeIndex,
      afterContent: afterIndex
    })
  }
  return {
    writes,
    removedIndexLines: cappedIndex.removed,
    needsYouItems,
    watermark: { indexLines: textLineCount(afterIndex), wikiPages: wikiPageSet.size }
  }
}

export async function buildDreamerMergePlan(options: {
  memoryRoot: string
  batchId: string
  scopes: readonly string[]
  notes: readonly ParsedInboxNote[]
  lfuScores: ReadonlyMap<string, number>
  historyByScope: Readonly<Record<string, readonly DomainMemoryHistoryEntry[]>>
  nowMs: number
}): Promise<MergePlanResult> {
  const writes: PlannedFileWrite[] = []
  const removedIndexLinesByScope: Record<string, string[]> = {}
  const needsYouItems: DreamReportNeedsYouItem[] = []
  const notesByScope = new Map<string, ParsedInboxNote[]>()

  for (const note of options.notes) {
    if (note.botMethodologySuggestion) {
      needsYouItems.push({
        kind: 'soul_suggestion',
        summary: note.botMethodologySuggestion,
        ref: note.fileName
      })
    }
    const list = notesByScope.get(note.routedScope) ?? []
    list.push(note)
    notesByScope.set(note.routedScope, list)
  }

  const scopeWatermarks: Record<string, { indexLines: number; wikiPages: number }> = {}
  const nonSharedScopes = [...new Set([...options.scopes, ...notesByScope.keys()])].filter(
    (scope) => scope !== 'shared'
  )

  for (const scope of nonSharedScopes) {
    const res = await planSingleScopeMerge({
      memoryRoot: options.memoryRoot,
      batchId: options.batchId,
      scope,
      scopeNotes: notesByScope.get(scope) ?? [],
      lfuScores: options.lfuScores,
      history: options.historyByScope[scope] ?? [],
      nowMs: options.nowMs
    })
    writes.push(...res.writes)
    removedIndexLinesByScope[scope] = res.removedIndexLines
    needsYouItems.push(...res.needsYouItems)
    scopeWatermarks[scope] = res.watermark
  }

  const shared = await planSharedDomainMerge({
    memoryRoot: options.memoryRoot,
    sharedNotes: notesByScope.get('shared') ?? [],
    lfuScores: options.lfuScores,
    todayIso: new Date(options.nowMs).toISOString().slice(0, 10)
  })
  writes.push(...shared.writes)
  removedIndexLinesByScope.shared = shared.removedIndexLines
  needsYouItems.push(...shared.needsYouItems)

  return {
    writes,
    removedIndexLinesByScope,
    workflowTransitions: shared.workflowTransitions,
    needsYouItems,
    mergedCount: options.notes.length,
    watermarks: { scopes: scopeWatermarks, sharedIndexLines: shared.sharedIndexLines }
  }
}
