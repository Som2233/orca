// 4-layer primary long-context loop & serial /clear lineage rotation across all BOT_AGENTS (SRC-21).
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  buildClearRotationSeed,
  buildControlPlaneSituationBlock,
  estimateCjkSafeContextUsage,
  LAST_HUMAN_TURNS_COUNT,
  type HumanTurnExcerptItem
} from './bot-context-situation-block'

export {
  buildClearRotationSeed,
  buildControlPlaneSituationBlock,
  buildLastHumanTurnsExcerpt,
  CONTROL_PLANE_SITUATION_MAX_TOKENS,
  estimateCjkSafeContextUsage,
  estimateUtf8ByteFallbackUsage,
  LAST_HUMAN_TURNS_COUNT,
  LAST_HUMAN_TURNS_MAX_TOKENS,
  type HumanTurnExcerptItem
} from './bot-context-situation-block'

export const PRIMARY_COMPACT_WATERLINE_TOKENS = 45_000
export const PRIMARY_NO_COMPACT_WATERLINE_TOKENS = 35_000
export const PRIMARY_WATERLINE_MAX_TURNS = 25
export const PRIMARY_IDLE_ROTATION_MS = 15 * 60 * 1000
export const PRIMARY_MAINTENANCE_HOUR = 2
export const PRIMARY_MAINTENANCE_START_MINUTE = 30
export const PRIMARY_MAINTENANCE_END_MINUTE = 45

export function isIdleOrMaintenanceSlot(lastHumanInputAt: number | null, nowMs: number): boolean {
  if (lastHumanInputAt !== null && nowMs - lastHumanInputAt >= PRIMARY_IDLE_ROTATION_MS) {
    return true
  }
  const date = new Date(nowMs)
  const hours = date.getHours()
  const minutes = date.getMinutes()
  return (
    hours === PRIMARY_MAINTENANCE_HOUR &&
    minutes >= PRIMARY_MAINTENANCE_START_MINUTE &&
    minutes < PRIMARY_MAINTENANCE_END_MINUTE
  )
}

export function shouldRotatePrimaryContext(input: {
  estimatedTokens: number
  turnCount: number
  supportsCompact: boolean
  lastHumanInputAt: number | null
  nowMs?: number
}): { shouldRotate: boolean; reason: string | null; thresholdTokens: number } {
  const nowMs = input.nowMs ?? Date.now()
  const thresholdTokens = input.supportsCompact
    ? PRIMARY_COMPACT_WATERLINE_TOKENS
    : PRIMARY_NO_COMPACT_WATERLINE_TOKENS
  const overTokens = input.estimatedTokens >= thresholdTokens
  const overTurns = input.turnCount >= PRIMARY_WATERLINE_MAX_TURNS
  if (!overTokens && !overTurns) {
    return { shouldRotate: false, reason: null, thresholdTokens }
  }
  if (!isIdleOrMaintenanceSlot(input.lastHumanInputAt, nowMs)) {
    return { shouldRotate: false, reason: 'session_not_idle', thresholdTokens }
  }
  return {
    shouldRotate: true,
    reason: overTokens ? 'token_waterline_exceeded' : 'turn_waterline_exceeded',
    thresholdTokens
  }
}

export type ClearLineageRotationOutcome =
  | {
      rotated: true
      rootSessionId: string
      childSessionId: string
      seedText: string
      situationBlockTokens: number
    }
  | {
      rotated: false
      abortedReason: string
    }

/**
 * Rotates Track 1 Owner Home Chat via serial `/clear` lineage (NEVER `/new` / closeReplacedBotChat),
 * preserving `canonicalOrcaSessionId` so in-flight cross-bot replies route 100% to the new child session.
 */
export async function rotatePrimaryViaClearLineage(params: {
  sessionId: string
  db: OrchestrationDb
  frozenPrefix: string
  recentHumanTurns?: readonly HumanTurnExcerptItem[]
  scopeIndexes?: readonly string[]
  resolveCanonicalSessionId: (sessionId: string) => string
  hasConcurrentWakeup: () => boolean
  executeSerialClear: (sessionId: string) => Promise<{
    ok: boolean
    replacementSessionId?: string
    refusalReason?: string
  }>
  onSeedPrepared?: (seedText: string, childSessionId: string) => void
}): Promise<ClearLineageRotationOutcome> {
  if (params.hasConcurrentWakeup()) {
    return { rotated: false, abortedReason: 'concurrent_wakeup_before_clear' }
  }
  const rootSessionId = params.resolveCanonicalSessionId(params.sessionId)
  const situationBlock = buildControlPlaneSituationBlock(params.db, {
    scopeIndexes: params.scopeIndexes
  })
  const seedText = buildClearRotationSeed({
    frozenPrefix: params.frozenPrefix,
    situationBlock,
    recentHumanTurns: params.recentHumanTurns
  })

  if (params.hasConcurrentWakeup()) {
    return { rotated: false, abortedReason: 'concurrent_wakeup_before_dispatch' }
  }

  const clearResult = await params.executeSerialClear(params.sessionId)
  if (!clearResult.ok) {
    return {
      rotated: false,
      abortedReason: clearResult.refusalReason ?? 'clear_command_refused'
    }
  }
  if (params.hasConcurrentWakeup()) {
    return { rotated: false, abortedReason: 'concurrent_wakeup_during_clear' }
  }

  const childSessionId = clearResult.replacementSessionId ?? params.sessionId
  params.onSeedPrepared?.(seedText, childSessionId)
  return {
    rotated: true,
    rootSessionId,
    childSessionId,
    seedText,
    situationBlockTokens: estimateCjkSafeContextUsage(situationBlock)
  }
}

type GuardSessionMetrics = {
  estimatedTokens: number
  turnCount: number
  lastHumanInputAt: number | null
  wakeupGeneration: number
  recentHumanTurns: HumanTurnExcerptItem[]
}

export class ContextWaterlineGuard {
  private readonly metrics = new Map<string, GuardSessionMetrics>()

  private getOrCreate(sessionId: string): GuardSessionMetrics {
    let entry = this.metrics.get(sessionId)
    if (!entry) {
      entry = {
        estimatedTokens: 0,
        turnCount: 0,
        lastHumanInputAt: null,
        wakeupGeneration: 0,
        recentHumanTurns: []
      }
      this.metrics.set(sessionId, entry)
    }
    return entry
  }

  recordHumanInput(sessionId: string, text: string, nowMs = Date.now()): void {
    const entry = this.getOrCreate(sessionId)
    entry.wakeupGeneration += 1
    entry.lastHumanInputAt = nowMs
    entry.turnCount += 1
    entry.estimatedTokens += estimateCjkSafeContextUsage(text)
    entry.recentHumanTurns.push({ role: 'user', text })
    if (entry.recentHumanTurns.length > LAST_HUMAN_TURNS_COUNT * 2) {
      entry.recentHumanTurns.splice(0, entry.recentHumanTurns.length - LAST_HUMAN_TURNS_COUNT)
    }
  }

  recordAssistantOutput(sessionId: string, text: string, reportedTokens?: number): void {
    const entry = this.getOrCreate(sessionId)
    entry.estimatedTokens =
      typeof reportedTokens === 'number' && Number.isFinite(reportedTokens) && reportedTokens > 0
        ? Math.max(entry.estimatedTokens, Math.ceil(reportedTokens))
        : entry.estimatedTokens + estimateCjkSafeContextUsage(text)
  }

  recordLateReplyWakeup(sessionId: string): void {
    this.getOrCreate(sessionId).wakeupGeneration += 1
  }

  getMetrics(sessionId: string): Readonly<GuardSessionMetrics> | null {
    return this.metrics.get(sessionId) ?? null
  }

  resetAfterClear(oldSessionId: string, childSessionId: string, seedTokens: number): void {
    const previous = this.metrics.get(oldSessionId)
    this.metrics.set(childSessionId, {
      estimatedTokens: seedTokens,
      turnCount: 0,
      lastHumanInputAt: previous?.lastHumanInputAt ?? null,
      wakeupGeneration: previous?.wakeupGeneration ?? 0,
      recentHumanTurns: previous ? previous.recentHumanTurns.slice(-LAST_HUMAN_TURNS_COUNT) : []
    })
  }

  async evaluateAndMaybeRotate(params: {
    sessionId: string
    db: OrchestrationDb
    supportsCompact: boolean
    frozenPrefix: string
    scopeIndexes?: readonly string[]
    resolveCanonicalSessionId: (sessionId: string) => string
    executeSerialClear: (sessionId: string) => Promise<{
      ok: boolean
      replacementSessionId?: string
      refusalReason?: string
    }>
    onSeedPrepared?: (seedText: string, childSessionId: string) => void
    nowMs?: number
  }): Promise<ClearLineageRotationOutcome> {
    const entry = this.metrics.get(params.sessionId)
    if (!entry) {
      return { rotated: false, abortedReason: 'no_session_metrics' }
    }
    const decision = shouldRotatePrimaryContext({
      estimatedTokens: entry.estimatedTokens,
      turnCount: entry.turnCount,
      supportsCompact: params.supportsCompact,
      lastHumanInputAt: entry.lastHumanInputAt,
      nowMs: params.nowMs
    })
    if (!decision.shouldRotate) {
      return { rotated: false, abortedReason: decision.reason ?? 'below_waterline' }
    }
    const startGen = entry.wakeupGeneration
    const outcome = await rotatePrimaryViaClearLineage({
      sessionId: params.sessionId,
      db: params.db,
      frozenPrefix: params.frozenPrefix,
      recentHumanTurns: entry.recentHumanTurns,
      scopeIndexes: params.scopeIndexes,
      resolveCanonicalSessionId: params.resolveCanonicalSessionId,
      hasConcurrentWakeup: () =>
        (this.metrics.get(params.sessionId)?.wakeupGeneration ?? startGen) !== startGen,
      executeSerialClear: params.executeSerialClear,
      onSeedPrepared: params.onSeedPrepared
    })
    if (outcome.rotated) {
      this.resetAfterClear(
        params.sessionId,
        outcome.childSessionId,
        estimateCjkSafeContextUsage(outcome.seedText)
      )
    }
    return outcome
  }
}
