// Generalized multi-domain offline Dreamer (bot / domain_scope / shared) with 7-step ETL & 90-day Undo (SRC-33).
import * as fsp from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DreamerMode, DreamReport } from '../../shared/memory/three-domain-memory-types'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { BotTidyUpSlots } from '../bots/bot-tidy-up-slots'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  appendDomainMemorySnapshot,
  listDomainMemoryHistory,
  readDreamerModeConfig,
  type DomainMemoryFileSnapshot,
  type DomainMemoryHistoryEntry
} from './domain-memory-history'
import { acquireDreamerLock } from './dreamer-lock'
import { buildDreamerMergePlan } from './dreamer-merge-engine'
import {
  archiveBatchDir,
  evaluateDreamerPrecheck,
  freezeInboxNotes,
  processingBatchDir,
  reconcileAndRouteNotes
} from './dreamer-reconciler'
import { formatDreamReportMarkdown, tryCommitMemoryBatch } from './dreamer-report-commit'
import { proposeEligibleWorkflowSkillsFromDreamer } from './dreamer-workflow-skill-proposer'
import { memoryMetaDirectory, resolveMemoryRoot } from './three-domain-memory-root'
import { buildDecayedLfuScoreMap, readMemoryHits } from './workflow-hit-tracker'

export type RunMultiDomainDreamerOptions = {
  memoryRoot?: string
  userDataPath?: string
  mode?: DreamerMode
  scopes?: readonly string[]
  force?: boolean
  now?: () => number
  ownerId?: string
  repoRootsByScope?: Readonly<Record<string, string>>
  existingItemNumbers?: ReadonlySet<number>
  slots?: BotTidyUpSlots
  db?: OrchestrationDb | null
  lockStaleMs?: number
  gitCommit?: boolean
}

export type RunMultiDomainDreamerResult =
  | {
      status: 'completed'
      batchId: string
      mode: DreamerMode
      report: DreamReport
      reportPath: string
      committedGit: boolean
      snapshotIdsByScope: Record<string, string>
      proposedSkillSlugs?: string[]
    }
  | {
      status: 'skipped_precheck' | 'skipped_locked' | 'skipped_disabled'
      reason: string
    }

export function isUnifiedDreamerEngineEnabled(): boolean {
  return process.env.ORCA_UNIFIED_DREAMER_ENGINE !== 'false'
}

function formatBatchId(nowMs: number): string {
  const date = new Date(nowMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`
}

/**
 * Executes the 7-step multi-domain offline Dreamer ETL pipeline across `scopes/*` and `shared`:
 * 1) Precheck & atomic snapshot freeze (`inbox/*.md` -> `processing/<batchId>/`);
 * 2) Source reconciliation (drop expired/deleted refs);
 * 3) 3-domain routing correction;
 * 4) Per-page single-writer L2 merge;
 * 5) Hard 4-layer capacity enforcement + 30d decayed-LFU + 14d readd-guard;
 * 6) Workflow clustering (`candidate -> verified` at distinct_items>=2, success>=3, fail===0);
 * 7) Two-phase atomic commit (L2 first -> L3 atomic temp+rename -> archive -> DreamReport -> git commit -> 90d external Undo snapshot).
 */
export async function runMultiDomainDreamer(
  options: RunMultiDomainDreamerOptions = {}
): Promise<RunMultiDomainDreamerResult> {
  if (!isUnifiedDreamerEngineEnabled()) {
    return { status: 'skipped_disabled', reason: 'ORCA_UNIFIED_DREAMER_ENGINE is disabled' }
  }
  const nowFn = options.now ?? Date.now
  const nowMs = nowFn()
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options.memoryRoot })
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  const mode: DreamerMode = options.mode ?? (await readDreamerModeConfig(userDataPath)).mode
  const batchId = formatBatchId(nowMs)
  const slotKey = `dreamer:${batchId}`

  // Step 1a: Zero-token precheck before taking lock
  const precheck = await evaluateDreamerPrecheck({
    memoryRoot,
    scopes: options.scopes,
    force: options.force,
    nowMs
  })
  if (!precheck.shouldRun) {
    return { status: 'skipped_precheck', reason: precheck.reason }
  }

  // Acquire shared global concurrency slot when provided
  let releaseSlot: (() => void) | undefined
  if (options.slots) {
    if (options.slots.holds('domain-dreamer')) {
      return { status: 'skipped_locked', reason: 'domain-dreamer slot already held' }
    }
    options.slots.hold('domain-dreamer')
    releaseSlot = await options.slots.take('domain-dreamer', { now: options.force === true })
  }

  const lockResult = await acquireDreamerLock({
    memoryRoot,
    ownerId: options.ownerId ?? slotKey,
    snapshotSeed: `${batchId}:${precheck.totalInboxNotes}:${precheck.scopes.join(',')}`,
    now: nowFn,
    staleMs: options.lockStaleMs
  })
  if (!lockResult.acquired) {
    releaseSlot?.()
    options.slots?.drop('domain-dreamer')
    return { status: 'skipped_locked', reason: 'dreamer.lock is actively held by another run' }
  }

  try {
    const observeOnly = mode === 'observe'
    // Step 1b: Atomic snapshot freeze (in-place read-only during observe mode)
    const frozenNotes = await freezeInboxNotes({
      memoryRoot,
      scopes: precheck.scopes,
      batchId,
      observeOnly
    })

    // Steps 2 & 3: Source reconciliation & 3-domain routing
    const reconciled = await reconcileAndRouteNotes({
      notes: frozenNotes,
      nowMs,
      repoRootsByScope: options.repoRootsByScope,
      existingItemNumbers: options.existingItemNumbers
    })

    // Load 30-day decayed-LFU scores & recent external history for 14-day readd-guard
    const hits = await readMemoryHits(memoryRoot)
    const lfuScores = buildDecayedLfuScoreMap(hits, nowMs)
    const historyByScope: Record<string, DomainMemoryHistoryEntry[]> = {}
    for (const scope of precheck.scopes) {
      historyByScope[scope] = await listDomainMemoryHistory(scope, { userDataPath, now: nowFn })
    }

    // Steps 4, 5 & 6: Compute single-writer L2/L3 merge plan & workflow clustering
    const plan = await buildDreamerMergePlan({
      memoryRoot,
      batchId,
      scopes: precheck.scopes,
      notes: reconciled.kept,
      lfuScores,
      historyByScope,
      nowMs
    })

    const byScope: Record<string, number> = {}
    for (const note of frozenNotes) {
      byScope[note.originalScope] = (byScope[note.originalScope] ?? 0) + 1
    }

    const report: DreamReport = {
      batchId,
      mode,
      stats: {
        processed: frozenNotes.length,
        merged: reconciled.kept.length,
        dropped: reconciled.drops.length,
        byScope
      },
      capacityWatermarks: plan.watermarks,
      drops: reconciled.drops,
      workflowTransitions: plan.workflowTransitions,
      needsYouItems: plan.needsYouItems
    }

    const snapshotIdsByScope: Record<string, string> = {}
    const proposedSkillSlugs: string[] = []
    let committedGit = false

    // Step 7: Two-phase atomic commit (auto mode only; observe mode performs zero L2/L3/inbox disk mutations)
    if (!observeOnly) {
      // Phase 1: Write & validate all L2 Wiki / shared workflow pages first
      const l2Writes = plan.writes.filter((entry) => entry.layer === 'l2')
      for (const write of l2Writes) {
        await fsp.mkdir(dirname(write.fullPath), { recursive: true })
        await writeFileDurable(
          durableWriteTempPath(write.fullPath),
          write.fullPath,
          write.afterContent
        )
      }
      // Phase 2: Atomic temp-file-and-rename on L3 SCOPE.md and shared/index.md
      const l3Writes = plan.writes.filter((entry) => entry.layer === 'l3')
      for (const write of l3Writes) {
        await fsp.mkdir(dirname(write.fullPath), { recursive: true })
        await writeFileDurable(
          durableWriteTempPath(write.fullPath),
          write.fullPath,
          write.afterContent
        )
      }
      // Move processing/<batchId> -> archive/<batchId>
      for (const scope of precheck.scopes) {
        const procDir = processingBatchDir(memoryRoot, scope, batchId)
        const exists = await fsp
          .stat(procDir)
          .then((s) => s.isDirectory())
          .catch(() => false)
        if (!exists) {
          continue
        }
        const archDir = archiveBatchDir(memoryRoot, scope, batchId)
        await fsp.mkdir(dirname(archDir), { recursive: true })
        await fsp.rename(procDir, archDir)
      }
      // Append external 90-day tamper-proof history snapshots per modified scope
      const filesByScope = new Map<string, DomainMemoryFileSnapshot[]>()
      for (const write of plan.writes) {
        const list = filesByScope.get(write.scopeKey) ?? []
        list.push({
          relativePath: write.relativePath,
          beforeContent: write.beforeContent,
          afterContent: write.afterContent
        })
        filesByScope.set(write.scopeKey, list)
      }
      for (const [scopeKey, files] of filesByScope.entries()) {
        const entry = await appendDomainMemorySnapshot(
          {
            scopeKey,
            batchId,
            kind: 'dreamer',
            summary: `Dreamer ${batchId}: merged ${report.stats.merged}, dropped ${report.stats.dropped}`,
            removedIndexLines: plan.removedIndexLinesByScope[scopeKey] ?? [],
            files
          },
          { userDataPath, now: nowFn }
        )
        snapshotIdsByScope[scopeKey] = entry.snapshotId
      }
      if (options.db) {
        const proposals = await proposeEligibleWorkflowSkillsFromDreamer({
          db: options.db,
          memoryRoot,
          userDataPath,
          now: nowFn
        })
        proposedSkillSlugs.push(...proposals.proposedSlugs)
        report.needsYouItems.push(...proposals.needsYouItems)
      }
    }

    // Write DreamReport & update last-dream.txt
    const runsDir = join(memoryMetaDirectory(memoryRoot), 'dream-runs')
    await fsp.mkdir(runsDir, { recursive: true })
    const reportPath = join(runsDir, `${batchId}.md`)
    await writeFileDurable(
      durableWriteTempPath(reportPath),
      reportPath,
      formatDreamReportMarkdown(report)
    )
    if (!observeOnly) {
      const lastDreamPath = join(memoryMetaDirectory(memoryRoot), 'last-dream.txt')
      await writeFileDurable(
        durableWriteTempPath(lastDreamPath),
        lastDreamPath,
        `${new Date(nowMs).toISOString()}\n`
      )
      if (options.gitCommit !== false) {
        committedGit = await tryCommitMemoryBatch(memoryRoot, batchId)
      }
    }

    return {
      status: 'completed',
      batchId,
      mode,
      report,
      reportPath,
      committedGit,
      snapshotIdsByScope,
      ...(proposedSkillSlugs.length > 0 ? { proposedSkillSlugs } : {})
    }
  } finally {
    await lockResult.handle.release()
    releaseSlot?.()
    options.slots?.drop('domain-dreamer')
  }
}
