// SQLite & CAS query helpers backing harness.programs.list (Module 3).
import { sanitizeBotTaskText } from '#shared/bots/bot-natural-status'
import type {
  ProgramLifecyclePhase,
  StandingProgramManifest
} from '#shared/programs/standing-program-types'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { CasDeliverableLibraryItem } from './deliverables-cas-store'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_RULE_LINES = 8
const MAX_SUBTASKS_PER_PROGRAM = 20
const MAX_DELIVERABLES_PER_PROGRAM = 12
const EXTERNAL_ANCHOR_TYPES = new Set(['slack_thread', 'feishu_thread', 'telegram_topic'])

export type ProgramSubtaskNaturalStatus =
  | 'auto_checked'
  | 'in_progress'
  | 'waiting_prev'
  | 'needs_you'
  | 'done'

export type LongTermProgramSubtaskView = {
  id: string
  title: string
  status: ProgramSubtaskNaturalStatus
  updatedAt: string
}

export type LongTermProgramChannelView = {
  anchorType: string
  anchorKey: string
  targetBotId: string
  requiresOutboundConfirm: boolean
}

export type LongTermProgramDeliverableView = {
  sha256: string
  fileName: string
  title: string
  summary: string | null
  sizeBytes: number
  mimeKind: CasDeliverableLibraryItem['mimeKind']
  previewable: boolean
  updatedAt: number
  resolvedPath: string
}

export function computeObserveDayNumber(
  phase: ProgramLifecyclePhase,
  observeStartedAt: string | null | undefined,
  observeMinDays: number,
  nowMs: number
): number | null {
  if (phase !== 'observe') {
    return null
  }
  const startedMs = observeStartedAt ? Date.parse(observeStartedAt) : Number.NaN
  if (!Number.isFinite(startedMs)) {
    return 1
  }
  const elapsedDays = Math.floor(Math.max(0, nowMs - startedMs) / DAY_MS) + 1
  return observeMinDays > 0 ? Math.min(observeMinDays, elapsedDays) : elapsedDays
}

export function extractScopeRedlineSummary(content: string | null): string[] {
  if (!content) {
    return []
  }
  const lines: string[] = []
  for (const raw of content.split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('<!--') || trimmed.startsWith('#')) {
      continue
    }
    const cleaned = trimmed.replace(/^[-*•]\s+/, '').trim()
    if (cleaned.length < 2) {
      continue
    }
    lines.push(cleaned)
    if (lines.length >= MAX_RULE_LINES) {
      break
    }
  }
  return lines
}

function mapTaskToNaturalStatus(row: {
  status: string
  verificationStatus: string
  needsAuth: boolean
}): ProgramSubtaskNaturalStatus {
  if (row.needsAuth || row.status === 'failed') {
    return 'needs_you'
  }
  if (row.verificationStatus === 'step1_passed' || row.verificationStatus === 'verified') {
    return 'auto_checked'
  }
  if (row.status === 'completed') {
    return 'done'
  }
  if (row.status === 'dispatched') {
    return 'in_progress'
  }
  return 'waiting_prev'
}

export function readProgramAnchors(
  db: OrchestrationDb,
  programId: string,
  scopeKey: string
): {
  channels: LongTermProgramChannelView[]
  botIds: string[]
  dispatchIds: string[]
} {
  const rows = db.db
    .prepare(
      `SELECT anchor_type, anchor_key, target_bot, last_dispatch_id
       FROM scope_anchor_bindings
       WHERE (program_id = ? OR scope_key = ?) AND status != 'closed'
       ORDER BY updated_at DESC
       LIMIT 64`
    )
    .all(programId, scopeKey) as {
    anchor_type: string
    anchor_key: string
    target_bot: string
    last_dispatch_id: string | null
  }[]

  const channels: LongTermProgramChannelView[] = []
  const botSet = new Set<string>()
  const dispatchSet = new Set<string>()
  for (const row of rows) {
    if (row.target_bot) {
      botSet.add(row.target_bot)
    }
    if (row.last_dispatch_id) {
      dispatchSet.add(row.last_dispatch_id)
    }
    channels.push({
      anchorType: row.anchor_type,
      anchorKey: row.anchor_key,
      targetBotId: row.target_bot,
      requiresOutboundConfirm: EXTERNAL_ANCHOR_TYPES.has(row.anchor_type)
    })
  }
  return { channels, botIds: [...botSet], dispatchIds: [...dispatchSet] }
}

export function readProgramSubtasks(
  db: OrchestrationDb,
  programId: string,
  scopeKey: string,
  linkedDispatchIds: readonly string[],
  botIdsOut: Set<string>
): LongTermProgramSubtaskView[] {
  const programMarker = `%Program-Id: \`${programId}\`%`
  const scopeMarker = `%Scope-Key: \`${scopeKey}\`%`
  const dispatchJson = JSON.stringify(linkedDispatchIds)
  const rows = db.db
    .prepare(
      `SELECT DISTINCT
         t.id AS task_id,
         t.task_title AS task_title,
         t.display_name AS display_name,
         t.status AS status,
         t.verification_status AS verification_status,
         COALESCE(t.completed_at, t.created_at) AS updated_at,
         l.target_bot AS lease_bot,
         l.state AS lease_state
       FROM tasks t
       LEFT JOIN dispatch_contexts dc ON dc.task_id = t.id
       LEFT JOIN cross_bot_watchdog_leases l ON l.dispatch_id = dc.id
       WHERE t.spec LIKE ?
          OR t.spec LIKE ?
          OR (? != '[]' AND dc.id IN (SELECT value FROM json_each(?)))
       ORDER BY t.created_at DESC
       LIMIT ?`
    )
    .all(programMarker, scopeMarker, dispatchJson, dispatchJson, MAX_SUBTASKS_PER_PROGRAM) as {
    task_id: string
    task_title: string | null
    display_name: string | null
    status: string
    verification_status: string
    updated_at: string
    lease_bot: string | null
    lease_state: string | null
  }[]

  const seen = new Set<string>()
  const result: LongTermProgramSubtaskView[] = []
  for (const row of rows) {
    if (row.lease_bot) {
      botIdsOut.add(row.lease_bot)
    }
    if (seen.has(row.task_id)) {
      continue
    }
    seen.add(row.task_id)
    const rawTitle = row.task_title ?? row.display_name ?? ''
    const title = sanitizeBotTaskText(rawTitle) ?? ''
    if (!title) {
      continue
    }
    const needsAuth = row.lease_state === 'paused_auth_challenge' || row.lease_state === 'escalated'
    result.push({
      id: row.task_id,
      title,
      status: mapTaskToNaturalStatus({
        status: row.status,
        verificationStatus: row.verification_status,
        needsAuth
      }),
      updatedAt: row.updated_at
    })
  }
  return result
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesBoundedIdentifier(haystack: string, identifier: string): boolean {
  const escaped = escapeRegexLiteral(identifier)
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i')
  return pattern.test(haystack)
}

function matchesExplicitShortTag(haystack: string, shortTag: string): boolean {
  const escaped = escapeRegexLiteral(shortTag)
  const explicitPattern = new RegExp(
    `(?:(?:scope[-_]?tag|tag)\\s*[:=]\\s*${escaped}|\\[${escaped}\\]|(?:^|\\s)#${escaped})(?:$|[^a-z0-9_-])`,
    'i'
  )
  return explicitPattern.test(haystack)
}

export function matchProgramDeliverables(
  allDeliverables: readonly CasDeliverableLibraryItem[],
  manifest: StandingProgramManifest
): LongTermProgramDeliverableView[] {
  const primaryIdentifiers = [manifest.programId, manifest.scopeKey]
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 3)
  const scopeTag = manifest.scopeTag.trim().toLowerCase()

  const matched = allDeliverables.filter((item) => {
    const haystack = `${item.fileName} ${item.title} ${item.summary ?? ''}`
    if (primaryIdentifiers.some((id) => matchesBoundedIdentifier(haystack, id))) {
      return true
    }
    if (scopeTag.length >= 4) {
      return matchesBoundedIdentifier(haystack, scopeTag)
    }
    if (scopeTag.length >= 2) {
      return matchesExplicitShortTag(haystack, scopeTag)
    }
    return false
  })
  return matched.slice(0, MAX_DELIVERABLES_PER_PROGRAM).map((item) => ({
    sha256: item.sha256,
    fileName: item.fileName,
    title: item.title,
    summary: item.summary,
    sizeBytes: item.sizeBytes,
    mimeKind: item.mimeKind,
    previewable: item.previewable,
    updatedAt: item.updatedAt,
    resolvedPath: item.resolvedPath
  }))
}
