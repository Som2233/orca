// Context space status & rotation summary helpers extracted from PrimaryContextWaterlineScheduler.
import { sanitizeBotTaskText } from '#shared/bots/bot-natural-status'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  PRIMARY_COMPACT_WATERLINE_TOKENS,
  PRIMARY_NO_COMPACT_WATERLINE_TOKENS,
  PRIMARY_WATERLINE_MAX_TURNS,
  type ContextWaterlineGuard
} from './bot-context-waterline-guard'

export type PrimaryContextRotationSummary = {
  rotatedAt: number
  preservedRulesCount: number
  activeTasks: string[]
  recentHighlights: string[]
}

export type PrimaryContextStatusSnapshot = {
  sessionId: string
  estimatedTokens: number
  thresholdTokens: number
  usagePercent: number
  turnCount: number
  maxTurns: number
  autoOrganizeEnabled: boolean
  rulesPreserved: boolean
  activeDelegationsCount: number
  lastRotationSummary: PrimaryContextRotationSummary | null
}

export function listActiveDelegatedTaskTitles(db: OrchestrationDb): string[] {
  try {
    const rows = db.db
      .prepare(
        `SELECT COALESCE(m.subject, t.task_title, t.display_name, l.target_bot) AS title
         FROM cross_bot_watchdog_leases l
         LEFT JOIN dispatch_contexts d ON d.id = l.dispatch_id
         LEFT JOIN tasks t ON t.id = d.task_id
         LEFT JOIN messages m ON m.id = l.ask_id
         WHERE l.state IN ('active', 'nudged', 'paused_auth_challenge', 'escalated')
         ORDER BY l.updated_at DESC
         LIMIT 8`
      )
      .all()
    return rows
      .map((row) => sanitizeBotTaskText(typeof row.title === 'string' ? row.title : null, 60))
      .filter((title): title is string => title !== null)
  } catch {
    return []
  }
}

export function capturePrimaryRotationSummary(
  guard: ContextWaterlineGuard,
  sessionId: string,
  db: OrchestrationDb,
  nowMs: number
): PrimaryContextRotationSummary {
  const metrics = guard.getMetrics(sessionId)
  const activeTasks = listActiveDelegatedTaskTitles(db)
  const recentHighlights = (metrics?.recentHumanTurns ?? [])
    .map((turn) => sanitizeBotTaskText(turn.text, 80))
    .filter((line): line is string => line !== null)
    .slice(-4)
  let preservedRulesCount = 1
  try {
    const countRow = db.db
      .prepare(`SELECT COUNT(*) AS cnt FROM program_manifests WHERE phase IN ('observe', 'active')`)
      .get()
    const activePrograms = Number(countRow?.cnt ?? 0)
    if (Number.isFinite(activePrograms) && activePrograms > 0) {
      preservedRulesCount = activePrograms + 1
    }
  } catch {
    // Fallback to baseline primary rules preserved.
  }
  return {
    rotatedAt: nowMs,
    preservedRulesCount,
    activeTasks,
    recentHighlights
  }
}

export function buildPrimaryContextStatus(input: {
  guard: ContextWaterlineGuard
  db: OrchestrationDb
  sessionId: string
  rootSessionId: string
  supportsCompact: boolean
  autoOrganizeEnabled: boolean
  lastRotationSummary: PrimaryContextRotationSummary | null
}): PrimaryContextStatusSnapshot {
  const thresholdTokens = input.supportsCompact
    ? PRIMARY_COMPACT_WATERLINE_TOKENS
    : PRIMARY_NO_COMPACT_WATERLINE_TOKENS
  const metrics =
    input.guard.getMetrics(input.sessionId) ?? input.guard.getMetrics(input.rootSessionId)
  const estimatedTokens = metrics?.estimatedTokens ?? 0
  const turnCount = metrics?.turnCount ?? 0
  const tokenPercent = thresholdTokens > 0 ? (estimatedTokens / thresholdTokens) * 100 : 0
  const turnPercent =
    PRIMARY_WATERLINE_MAX_TURNS > 0 ? (turnCount / PRIMARY_WATERLINE_MAX_TURNS) * 100 : 0
  const usagePercent = Math.min(100, Math.max(0, Math.round(Math.max(tokenPercent, turnPercent))))
  const activeTasks = listActiveDelegatedTaskTitles(input.db)
  return {
    sessionId: input.sessionId,
    estimatedTokens,
    thresholdTokens,
    usagePercent,
    turnCount,
    maxTurns: PRIMARY_WATERLINE_MAX_TURNS,
    autoOrganizeEnabled: input.autoOrganizeEnabled,
    rulesPreserved: true,
    activeDelegationsCount: activeTasks.length,
    lastRotationSummary: input.lastRotationSummary
  }
}
