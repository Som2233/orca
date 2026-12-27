// Deterministic <= 1,200-token SQLite control-plane situation block and CJK-safe token estimation (SRC-21).
import { estimateCjkSafeTokens } from '../runtime/orchestration/coordinator/verification/payload-firewall'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

export const CONTROL_PLANE_SITUATION_MAX_TOKENS = 1_200
export const LAST_HUMAN_TURNS_MAX_TOKENS = 1_000
export const LAST_HUMAN_TURNS_COUNT = 5

const CJK_CHAR_PATTERN =
  /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u

/** CJK-safe token estimate: ceil(cjkChars * 1.5 + nonCjkUtf8Bytes / 3.0). */
export function estimateCjkSafeContextUsage(text: string): number {
  if (!text) {
    return 0
  }
  let cjkChars = 0
  let nonCjkUtf8Bytes = 0
  for (const ch of text) {
    if (CJK_CHAR_PATTERN.test(ch)) {
      cjkChars += 1
    } else {
      nonCjkUtf8Bytes += Buffer.byteLength(ch, 'utf8')
    }
  }
  return Math.ceil(cjkChars * 1.5 + nonCjkUtf8Bytes / 3)
}

/** Conservative raw-byte fallback estimator when character breakdown is unavailable. */
export function estimateUtf8ByteFallbackUsage(utf8Bytes: number): number {
  if (!Number.isFinite(utf8Bytes) || utf8Bytes <= 0) {
    return 0
  }
  return Math.ceil(utf8Bytes / 1.8)
}

function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (estimateCjkSafeContextUsage(text) <= maxTokens) {
    return text
  }
  const suffix = '\n...[truncated]'
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const candidate = `${text.slice(0, mid)}${suffix}`
    if (estimateCjkSafeContextUsage(candidate) <= maxTokens) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return `${text.slice(0, low)}${suffix}`
}

type SituationRow = Record<string, unknown>

function readRows(db: OrchestrationDb, sql: string): SituationRow[] {
  try {
    const raw = db.db.prepare(sql).all()
    return raw.flatMap((row) =>
      row && typeof row === 'object' && !Array.isArray(row)
        ? [Object.fromEntries(Object.entries(row))]
        : []
    )
  } catch {
    return []
  }
}

/** Builds a deterministic <= 1,200-token SQLite snapshot of control-plane state. */
export function buildControlPlaneSituationBlock(
  db: OrchestrationDb,
  options?: { scopeIndexes?: readonly string[]; maxTokens?: number }
): string {
  const maxTokens = options?.maxTokens ?? CONTROL_PLANE_SITUATION_MAX_TOKENS
  const programs = readRows(
    db,
    `SELECT program_id, scope_tag, scope_key, phase FROM program_manifests
     WHERE phase IN ('setup','observe','active') ORDER BY program_id ASC LIMIT 12`
  )
  const leases = readRows(
    db,
    `SELECT ask_id, target_bot, state, surface_lock_key, lease_epoch FROM cross_bot_watchdog_leases
     WHERE state IN ('active','nudged','paused_auth_challenge') ORDER BY ask_id ASC LIMIT 16`
  )
  const approvals = readRows(
    db,
    `SELECT approval_id, approval_kind, target_ref_id, origin_session_id FROM security_approval_requests
     WHERE status = 'pending' ORDER BY created_at ASC, approval_id ASC LIMIT 12`
  )
  const scopes =
    options?.scopeIndexes && options.scopeIndexes.length > 0
      ? [...options.scopeIndexes]
      : [...new Set(programs.map((p) => String(p.scope_key ?? '')).filter(Boolean))]

  const lines: string[] = [
    '[Orca Control-Plane Situation Block — authoritative SQLite snapshot]',
    `Programs (${programs.length}): ${
      programs.length === 0
        ? 'none'
        : programs
            .map((p) => `${String(p.program_id)}[${String(p.phase)}:${String(p.scope_key)}]`)
            .join('; ')
    }`,
    `In-Flight Asks/Leases (${leases.length}): ${
      leases.length === 0
        ? 'none'
        : leases
            .map(
              (l) =>
                `${String(l.ask_id)}->${String(l.target_bot)}(${String(l.state)},ep=${String(l.lease_epoch)}${l.surface_lock_key ? `,lock=${String(l.surface_lock_key)}` : ''})`
            )
            .join('; ')
    }`,
    `Pending L2 Security Approvals (${approvals.length}): ${
      approvals.length === 0
        ? 'none'
        : approvals
            .map(
              (a) =>
                `${String(a.approval_id)}[${String(a.approval_kind)}:${String(a.target_ref_id)}]`
            )
            .join('; ')
    }`,
    `Active SCOPE.md Index (${scopes.length}): ${scopes.length === 0 ? 'none' : scopes.join(', ')}`
  ]

  const rendered = lines.join('\n')
  const budgeted = truncateToTokenBudget(rendered, maxTokens)
  return estimateCjkSafeTokens(budgeted) <= maxTokens
    ? budgeted
    : truncateToTokenBudget(budgeted, Math.max(200, maxTokens - 64))
}

export type HumanTurnExcerptItem = {
  role: 'user' | 'assistant'
  text: string
}

/** Deterministic last-5-human-turn excerpt capped at <= 1,000 tokens. */
export function buildLastHumanTurnsExcerpt(
  turns: readonly HumanTurnExcerptItem[],
  maxTokens = LAST_HUMAN_TURNS_MAX_TOKENS
): string {
  const humanTurns = turns.filter((turn) => turn.role === 'user').slice(-LAST_HUMAN_TURNS_COUNT)
  if (humanTurns.length === 0) {
    return ''
  }
  const lines = [
    '[Recent Owner Turns Excerpt]',
    ...humanTurns.map((turn, index) => `${index + 1}. ${turn.text.replace(/\s+/g, ' ').trim()}`)
  ]
  return truncateToTokenBudget(lines.join('\n'), maxTokens)
}

export function buildClearRotationSeed(params: {
  frozenPrefix: string
  situationBlock: string
  recentHumanTurns?: readonly HumanTurnExcerptItem[]
}): string {
  const excerpt = params.recentHumanTurns ? buildLastHumanTurnsExcerpt(params.recentHumanTurns) : ''
  return [params.frozenPrefix.trim(), params.situationBlock.trim(), excerpt.trim()]
    .filter(Boolean)
    .join('\n\n')
}

/** Tracks post-compaction SQLite situation-block and /clear rotation seed re-injection per session (SRC-21). */
export function createSituationReinjectTracker(provider?: (sessionId: string) => string | null) {
  const pending = new Set<string>()
  const pendingClearSeeds = new Map<string, string>()
  const carriedByTurn = new Map<string, string>()
  const carriedClearSeeds = new Map<string, string>()
  return {
    markCompacted: (sessionId: string) => {
      pending.add(sessionId)
    },
    seedAfterClear: (sessionId: string, seedText: string) => {
      if (seedText.trim()) {
        pendingClearSeeds.set(sessionId, seedText)
      }
      pending.add(sessionId)
    },
    plan: (sessionId: string): string | null => {
      if (!pending.has(sessionId)) {
        return null
      }
      const clearSeed = pendingClearSeeds.get(sessionId)
      if (clearSeed) {
        return clearSeed
      }
      return provider ? provider(sessionId) : null
    },
    commit: (
      sessionId: string,
      block: string | null,
      id: string | undefined,
      isCurrent: boolean
    ) => {
      const clearSeed = pendingClearSeeds.get(sessionId)
      if (block && id) {
        carriedByTurn.set(id, sessionId)
        if (clearSeed) {
          carriedClearSeeds.set(id, clearSeed)
        }
      }
      if (block && isCurrent) {
        pending.delete(sessionId)
        pendingClearSeeds.delete(sessionId)
      }
    },
    rollback: (sessionId: string, id: string | undefined): boolean => {
      if (id === undefined || carriedByTurn.get(id) !== sessionId) {
        return false
      }
      carriedByTurn.delete(id)
      pending.add(sessionId)
      const seed = carriedClearSeeds.get(id)
      if (seed) {
        pendingClearSeeds.set(sessionId, seed)
        carriedClearSeeds.delete(id)
      }
      return true
    }
  }
}
