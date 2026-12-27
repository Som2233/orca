// Dreamer Step 4 & 6 for shared domain: workflow clustering (candidate -> verified) & shared/index.md merge (SRC-33).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { textLineCount } from '../../shared/bots/bot-text-scan'
import {
  MEMORY_CAPACITY_LIMITS,
  type DreamReportNeedsYouItem,
  type DreamReportWorkflowTransition
} from '../../shared/memory/three-domain-memory-types'
import {
  capLinesPreserveHeader,
  EXTERNAL_UNVERIFIED_BANNER,
  extractDistinctItems,
  extractWorkflowSlug,
  MAX_NEW_L3_LINES_PER_NIGHT,
  parseWorkflowPage,
  serializeWorkflowPage,
  summarizeBullet,
  WORKFLOW_VERIFIED_MIN_DISTINCT_ITEMS,
  WORKFLOW_VERIFIED_MIN_SUCCESS,
  type PlannedFileWrite
} from './dreamer-capacity-format'
import type { ParsedInboxNote } from './dreamer-reconciler'
import {
  assertContainedMemoryPath,
  sharedDirectory,
  sharedIndexFilePath,
  toPosixRelative
} from './three-domain-memory-root'

export type SharedMergeResult = {
  writes: PlannedFileWrite[]
  removedIndexLines: string[]
  workflowTransitions: DreamReportWorkflowTransition[]
  needsYouItems: DreamReportNeedsYouItem[]
  sharedIndexLines: number
}

export async function planSharedDomainMerge(options: {
  memoryRoot: string
  sharedNotes: readonly ParsedInboxNote[]
  lfuScores: ReadonlyMap<string, number>
  todayIso: string
}): Promise<SharedMergeResult> {
  const writes: PlannedFileWrite[] = []
  const workflowTransitions: DreamReportWorkflowTransition[] = []
  const needsYouItems: DreamReportNeedsYouItem[] = []
  const verifiedForIndex: { slug: string; trigger: string }[] = []

  const workflowNotesBySlug = new Map<string, ParsedInboxNote[]>()
  const otherBySubdir = new Map<'pitfalls' | 'patterns', ParsedInboxNote[]>()

  for (const item of options.sharedNotes) {
    if (item.note.kind === 'workflow-candidate') {
      const slug = extractWorkflowSlug(item)
      const list = workflowNotesBySlug.get(slug) ?? []
      list.push(item)
      workflowNotesBySlug.set(slug, list)
    } else {
      const subdir = item.note.kind === 'pitfall' ? 'pitfalls' : 'patterns'
      const list = otherBySubdir.get(subdir) ?? []
      list.push(item)
      otherBySubdir.set(subdir, list)
    }
  }

  for (const [slug, group] of workflowNotesBySlug.entries()) {
    const wfPath = assertContainedMemoryPath(
      options.memoryRoot,
      join(sharedDirectory(options.memoryRoot), 'workflows', `${slug}.md`)
    )
    const beforeWf = await fsp.readFile(wfPath, 'utf8').catch(() => null)
    const meta = parseWorkflowPage(beforeWf, slug)
    const prevStatus = meta.status
    const hasExternal = group.some((entry) => entry.note.trust === 'external')

    for (const item of group) {
      for (const src of item.note.source) {
        if (!meta.evidence.includes(src)) {
          meta.evidence.push(src)
        }
      }
      if (item.originalScope !== 'shared' && !meta.projects.includes(item.originalScope)) {
        meta.projects.push(item.originalScope)
      }
      for (const role of item.note.roles ?? []) {
        if (!meta.roles.includes(role)) {
          meta.roles.push(role)
        }
      }
      if (item.note.trust === 'internal') {
        meta.success += 1
      }
      const bullet = summarizeBullet(item)
      if (!meta.body.includes(bullet)) {
        meta.body = `${meta.body}\n${bullet}`
      }
    }
    if (hasExternal && !meta.body.includes(EXTERNAL_UNVERIFIED_BANNER)) {
      meta.body = `${EXTERNAL_UNVERIFIED_BANNER}\n${meta.body}`
      needsYouItems.push({
        kind: 'external_promotion',
        summary: `External-trust workflow candidate "${slug}" blocked from auto-promotion to shared/index.md or Skill`,
        ref: `shared/workflows/${slug}.md`
      })
    }
    meta.distinctItems = Math.max(meta.distinctItems, extractDistinctItems(meta.evidence))

    if (
      !hasExternal &&
      meta.status === 'candidate' &&
      meta.distinctItems >= WORKFLOW_VERIFIED_MIN_DISTINCT_ITEMS &&
      meta.success >= WORKFLOW_VERIFIED_MIN_SUCCESS &&
      meta.fail === 0
    ) {
      meta.status = 'verified'
      workflowTransitions.push({
        slug,
        from: prevStatus,
        to: 'verified',
        success: meta.success,
        fail: meta.fail
      })
      verifiedForIndex.push({ slug, trigger: meta.trigger })
    }

    const afterWf = serializeWorkflowPage(meta, options.todayIso)
    if (afterWf !== beforeWf) {
      writes.push({
        scopeKey: 'shared',
        relativePath: toPosixRelative(options.memoryRoot, wfPath),
        fullPath: wfPath,
        layer: 'l2',
        beforeContent: beforeWf,
        afterContent: afterWf
      })
    }
  }

  for (const [subdir, group] of otherBySubdir.entries()) {
    const pagePath = assertContainedMemoryPath(
      options.memoryRoot,
      join(sharedDirectory(options.memoryRoot), subdir, 'general.md')
    )
    const beforePage = await fsp.readFile(pagePath, 'utf8').catch(() => null)
    const lines = beforePage
      ? beforePage.replace(/\r\n/g, '\n').split('\n')
      : [`# Shared ${subdir}`]
    if (group.some((entry) => entry.note.trust === 'external')) {
      if (!lines.includes(EXTERNAL_UNVERIFIED_BANNER)) {
        lines.splice(1, 0, EXTERNAL_UNVERIFIED_BANNER)
      }
      needsYouItems.push({
        kind: 'external_promotion',
        summary: `External-trust shared ${subdir} notes quarantined in shared/${subdir}/general.md`,
        ref: `shared/${subdir}/general.md`
      })
    }
    for (const item of group) {
      const bullet = summarizeBullet(item)
      if (!lines.includes(bullet)) {
        lines.push(bullet)
      }
    }
    const capped = capLinesPreserveHeader(
      lines,
      MEMORY_CAPACITY_LIMITS.SHARED_PAGE_MAX_LINES,
      options.lfuScores,
      'shared/'
    )
    const afterPage = `${capped.kept.join('\n').trimEnd()}\n`
    if (afterPage !== beforePage) {
      writes.push({
        scopeKey: 'shared',
        relativePath: toPosixRelative(options.memoryRoot, pagePath),
        fullPath: pagePath,
        layer: 'l2',
        beforeContent: beforePage,
        afterContent: afterPage
      })
    }
  }

  const sharedIdxPath = sharedIndexFilePath(options.memoryRoot)
  const beforeSharedIdx = await fsp.readFile(sharedIdxPath, 'utf8').catch(() => null)
  const sharedIdxLines = beforeSharedIdx
    ? beforeSharedIdx.replace(/\r\n/g, '\n').split('\n')
    : ['# Shared Verified Workflows Index']
  const sharedAdditions = verifiedForIndex
    .map((wf) => `- [[shared/workflows/${wf.slug}]] — ${wf.trigger}`)
    .filter((entryLine) => !sharedIdxLines.includes(entryLine))
    .slice(0, MAX_NEW_L3_LINES_PER_NIGHT)

  const cappedShared = capLinesPreserveHeader(
    [...sharedIdxLines, ...sharedAdditions],
    MEMORY_CAPACITY_LIMITS.SHARED_INDEX_MAX_LINES,
    options.lfuScores,
    'shared/'
  )
  const afterSharedIdx = `${cappedShared.kept.join('\n').trimEnd()}\n`
  if (sharedAdditions.length > 0 && afterSharedIdx !== beforeSharedIdx) {
    writes.push({
      scopeKey: 'shared',
      relativePath: toPosixRelative(options.memoryRoot, sharedIdxPath),
      fullPath: sharedIdxPath,
      layer: 'l3',
      beforeContent: beforeSharedIdx,
      afterContent: afterSharedIdx
    })
  }

  return {
    writes,
    removedIndexLines: cappedShared.removed,
    workflowTransitions,
    needsYouItems,
    sharedIndexLines: textLineCount(afterSharedIdx)
  }
}
