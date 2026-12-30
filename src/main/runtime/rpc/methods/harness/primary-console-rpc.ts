// Primary console live status snapshot & lossless /clear context organization RPC handlers (Module 1).
import {
  classifySubBotLiveState,
  sanitizeBotTaskText,
  type SubBotLiveStateKind
} from '#shared/bots/bot-natural-status'
import {
  getPrimaryContextWaterlineScheduler,
  type PrimaryContextRotationSummary,
  type PrimaryContextStatusSnapshot,
  type PrimaryContextWaterlineScheduler
} from '../../../../bots/bot-context-waterline-scheduler'
import {
  PRIMARY_COMPACT_WATERLINE_TOKENS,
  PRIMARY_WATERLINE_MAX_TURNS
} from '../../../../bots/bot-context-waterline-guard'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'

export type ConsoleBotActiveTask = {
  id: string
  askId: string | null
  dispatchId: string | null
  chatId: string | null
  title: string | null
  delegatedByPrimary: boolean
  startedAt: number
  state: 'working' | 'auth_challenge' | 'escalated'
  progressText: string | null
  needsVerification: boolean
}

export type ConsoleBotLiveSummary = {
  botId: string
  state: SubBotLiveStateKind
  taskTitle: string | null
  progressText: string | null
  activeTasks: ConsoleBotActiveTask[]
}

export type PrimaryConsoleStatusSnapshot = {
  context: PrimaryContextStatusSnapshot | null
  bots: ConsoleBotLiveSummary[]
  deferredComposingNoticeCount: number
}

export type PrimaryConsoleRotateResult = {
  rotated: boolean
  rootSessionId: string | null
  childSessionId: string | null
  abortedReason: string | null
  summary: PrimaryContextRotationSummary | null
}

type RuntimeConsoleHostLike = {
  getPrimaryContextWaterlineScheduler?: () => Pick<
    PrimaryContextWaterlineScheduler,
    'getContextStatus' | 'forceRotateSession'
  > | null
  getPrimaryContextStatus?: (sessionId: string) => PrimaryContextStatusSnapshot | null
  rotatePrimaryContextNow?: (sessionId: string) => Promise<{
    rotated: boolean
    rootSessionId?: string
    childSessionId?: string
    abortedReason?: string
    summary?: PrimaryContextRotationSummary
  }>
}

function parseTimestampMs(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw
  }
  if (typeof raw === 'string' && raw.trim()) {
    const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`
    const parsed = Date.parse(normalized)
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed
    }
  }
  return fallback
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/**
 * Reads live primary console context metrics, per-bot active delegated tasks (sanitized to natural language),
 * and composing-deferred notification counts strictly from SQLite + runtime state.
 */
export function readPrimaryConsoleStatus(
  db: OrchestrationDb,
  runtime: RuntimeConsoleHostLike | null | undefined,
  params?: { primarySessionId?: string }
): PrimaryConsoleStatusSnapshot {
  const now = Date.now()
  const rawLeases = db.db
    .prepare(
      `SELECT l.ask_id,
              l.dispatch_id,
              l.target_bot,
              l.target_chat_id,
              l.orca_session_id,
              l.state,
              l.heartbeat_at,
              l.updated_at,
              d.progress_note,
              d.dispatched_at,
              d.created_at AS dispatch_created_at,
              t.task_title,
              t.display_name,
              t.spec AS task_spec,
              m.subject AS message_subject,
              m.created_at AS message_created_at
       FROM cross_bot_watchdog_leases l
       LEFT JOIN dispatch_contexts d ON d.id = l.dispatch_id
       LEFT JOIN tasks t ON t.id = d.task_id
       LEFT JOIN messages m ON m.id = l.ask_id
       WHERE l.state IN ('active', 'nudged', 'paused_auth_challenge', 'escalated')
       ORDER BY l.updated_at DESC
       LIMIT 60`
    )
    .all()

  const tasksByBot = new Map<string, ConsoleBotActiveTask[]>()
  for (const row of rawLeases) {
    const botId = stringOrNull(row.target_bot)
    if (!botId) {
      continue
    }
    const askId = stringOrNull(row.ask_id)
    const dispatchId = stringOrNull(row.dispatch_id)
    const chatId = stringOrNull(row.orca_session_id) ?? stringOrNull(row.target_chat_id)
    const rawState = stringOrNull(row.state) ?? 'active'
    const needsVerification = rawState === 'paused_auth_challenge'
    const state: ConsoleBotActiveTask['state'] = needsVerification
      ? 'auth_challenge'
      : rawState === 'escalated'
        ? 'escalated'
        : 'working'
    const rawTitleCandidates = [
      stringOrNull(row.message_subject),
      stringOrNull(row.task_title),
      stringOrNull(row.display_name),
      stringOrNull(row.task_spec)
    ]
    const title =
      rawTitleCandidates.map((c) => sanitizeBotTaskText(c, 72)).find((v) => v !== null) ?? null
    const progressText = sanitizeBotTaskText(stringOrNull(row.progress_note), 96)
    const startedAt = parseTimestampMs(
      row.dispatched_at ?? row.message_created_at ?? row.dispatch_created_at ?? row.heartbeat_at,
      now
    )
    const task: ConsoleBotActiveTask = {
      id: askId ?? dispatchId ?? `${botId}:${startedAt}`,
      askId,
      dispatchId,
      chatId,
      title,
      delegatedByPrimary: true,
      startedAt,
      state,
      progressText,
      needsVerification
    }
    const list = tasksByBot.get(botId)
    if (list) {
      list.push(task)
    } else {
      tasksByBot.set(botId, [task])
    }
  }

  const bots: ConsoleBotLiveSummary[] = []
  for (const [botId, activeTasks] of tasksByBot) {
    const hasAuthChallenge = activeTasks.some((task) => task.needsVerification)
    const classified = classifySubBotLiveState({
      hasAuthChallenge,
      activeTaskTitles: activeTasks.map((task) => task.title),
      liveProgressText: activeTasks.find((task) => task.progressText)?.progressText ?? null,
      isWorkingFallback: activeTasks.length > 0
    })
    bots.push({
      botId,
      state: classified.kind,
      taskTitle: classified.taskTitle,
      progressText: classified.progressText,
      activeTasks
    })
  }

  let deferredComposingNoticeCount = 0
  try {
    const queuedRow = db.db
      .prepare(`SELECT COUNT(*) AS cnt FROM outbox_send_intents WHERE gate_status = 'queued'`)
      .get()
    deferredComposingNoticeCount = Math.max(0, Number(queuedRow?.cnt ?? 0))
  } catch {
    deferredComposingNoticeCount = 0
  }

  const primarySessionId = params?.primarySessionId?.trim()
  let context: PrimaryContextStatusSnapshot | null = null
  if (primarySessionId) {
    const scheduler =
      getPrimaryContextWaterlineScheduler(db) ?? runtime?.getPrimaryContextWaterlineScheduler?.()
    context = scheduler?.getContextStatus(primarySessionId) ??
      runtime?.getPrimaryContextStatus?.(primarySessionId) ?? {
        sessionId: primarySessionId,
        estimatedTokens: 0,
        thresholdTokens: PRIMARY_COMPACT_WATERLINE_TOKENS,
        usagePercent: 0,
        turnCount: 0,
        maxTurns: PRIMARY_WATERLINE_MAX_TURNS,
        autoOrganizeEnabled: true,
        rulesPreserved: true,
        activeDelegationsCount: rawLeases.length,
        lastRotationSummary: null
      }
  }

  return {
    context,
    bots,
    deferredComposingNoticeCount
  }
}

/** Triggers owner-requested same-root lossless /clear organization on the primary chat session. */
export async function rotatePrimaryContextRpc(
  runtime: RuntimeConsoleHostLike | null | undefined,
  params: { sessionId: string },
  db?: OrchestrationDb | null
): Promise<PrimaryConsoleRotateResult> {
  const scheduler =
    (db ? getPrimaryContextWaterlineScheduler(db) : null) ??
    runtime?.getPrimaryContextWaterlineScheduler?.()
  const rotateFn = scheduler
    ? (id: string) => scheduler.forceRotateSession(id)
    : runtime?.rotatePrimaryContextNow
  if (!rotateFn) {
    return {
      rotated: false,
      rootSessionId: null,
      childSessionId: null,
      abortedReason: 'scheduler_unavailable',
      summary: null
    }
  }
  const outcome = await rotateFn(params.sessionId)
  if (!outcome.rotated) {
    return {
      rotated: false,
      rootSessionId: null,
      childSessionId: null,
      abortedReason: outcome.abortedReason ?? 'rotation_aborted',
      summary: null
    }
  }
  return {
    rotated: true,
    rootSessionId: outcome.rootSessionId ?? params.sessionId,
    childSessionId: outcome.childSessionId ?? params.sessionId,
    abortedReason: null,
    summary: outcome.summary ?? null
  }
}
