// SLA override resolution and atomic 2FA resume deadline refresh for cross-bot watchdog leases.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { parseSlaOverrideMs } from './cross-bot-dispatch-surface-records'
import {
  DEFAULT_LEASE_HEARTBEAT_TTL_MS,
  LEASE_SELECT_COLUMNS,
  leaseSessionIdentity,
  resolveEffectiveSlaMs,
  toWatchdogLeaseRecord,
  type WatchdogLeaseRecord
} from './execution-surface-lease-record'
import {
  hasFrozenSameSessionLease,
  listSameSessionActiveWatchdogLeases
} from './execution-surface-session-fencing'

function readRowObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  return Object.fromEntries(Object.entries(raw))
}

function parseJsonPositiveNumberField(rawJson: unknown, path: readonly string[]): number | null {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return null
  }
  try {
    let cursor: unknown = JSON.parse(rawJson)
    for (const key of path) {
      if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
        return null
      }
      cursor = Object.fromEntries(Object.entries(cursor))[key]
    }
    return typeof cursor === 'number' && Number.isFinite(cursor) && cursor > 0 ? cursor : null
  } catch {
    return null
  }
}

function readActiveBundleSlaOverrideMs(db: OrchestrationDb, botId: string): number | null {
  const row = readRowObject(
    db.db
      .prepare(
        `SELECT bundle_json FROM bot_capability_bundles
         WHERE bot_id = ? AND enabled = 1 AND (approval_status = 'active' OR approved_at IS NOT NULL)
         LIMIT 1`
      )
      .get(botId)
  )
  return parseJsonPositiveNumberField(row?.bundle_json, ['routingCard', 'slaOverrideMs'])
}

function readActiveManifestSlaOverrideMs(
  db: OrchestrationDb,
  lease: Pick<WatchdogLeaseRecord, 'dispatchId' | 'targetBot' | 'targetChatId' | 'orcaSessionId'>
): number | null {
  const targetIdentity = leaseSessionIdentity(lease)
  const rows = db.db
    .prepare(
      `SELECT b.last_dispatch_id, b.target_chat_id, p.manifest_json
       FROM scope_anchor_bindings b
       JOIN program_manifests p ON p.program_id = b.program_id
       WHERE b.status = 'active'
         AND ((? IS NOT NULL AND b.last_dispatch_id = ?) OR b.target_bot = ?)
       ORDER BY b.updated_at DESC`
    )
    .all(lease.dispatchId, lease.dispatchId, lease.targetBot)

  for (const raw of rows) {
    const row = readRowObject(raw)
    if (!row) {
      continue
    }
    const dispatchMatch =
      lease.dispatchId !== null &&
      typeof row.last_dispatch_id === 'string' &&
      row.last_dispatch_id === lease.dispatchId
    const chatMatch =
      targetIdentity !== null &&
      typeof row.target_chat_id === 'string' &&
      leaseSessionIdentity({ targetChatId: row.target_chat_id }) === targetIdentity
    if (!dispatchMatch && !chatMatch) {
      continue
    }
    const override = parseJsonPositiveNumberField(row.manifest_json, ['slaOverrideMs'])
    if (override !== null) {
      return override
    }
  }
  return null
}

/** Resolves effective SLA ms for a lease, respecting explicit/manifest/bundle `slaOverrideMs`. */
export function resolveLeaseEffectiveSlaMs(
  db: OrchestrationDb,
  lease: Pick<
    WatchdogLeaseRecord,
    | 'slaTier'
    | 'mountedResourcesJson'
    | 'dispatchId'
    | 'targetBot'
    | 'targetChatId'
    | 'orcaSessionId'
  >,
  explicitSlaOverrideMs?: number | null
): number {
  const explicitOverride =
    typeof explicitSlaOverrideMs === 'number' &&
    Number.isFinite(explicitSlaOverrideMs) &&
    explicitSlaOverrideMs > 0
      ? explicitSlaOverrideMs
      : null
  const recordedOverride = parseSlaOverrideMs(lease.mountedResourcesJson)
  const manifestOverride =
    explicitOverride ?? recordedOverride ?? readActiveManifestSlaOverrideMs(db, lease)
  const bundleOverride = readActiveBundleSlaOverrideMs(db, lease.targetBot)
  return resolveEffectiveSlaMs({
    slaTier: lease.slaTier,
    manifestSlaOverrideMs: manifestOverride,
    bundleSlaOverrideMs: bundleOverride
  })
}

/**
 * Refreshes `sla_deadline_at`, `heartbeat_at`, `expires_at`, and `updated_at` for all queued
 * same-session active/nudged leases inside the caller's SQLite write transaction after 2FA resume.
 */
export function refreshSameSessionQueuedLeaseDeadlines(
  db: OrchestrationDb,
  resumedLease: WatchdogLeaseRecord,
  now: number
): WatchdogLeaseRecord[] {
  if (hasFrozenSameSessionLease(db, resumedLease)) {
    return []
  }
  const queuedLeases = listSameSessionActiveWatchdogLeases(db, resumedLease, {
    excludeAskId: resumedLease.askId
  })
  if (queuedLeases.length === 0) {
    return []
  }
  const stmt = db.db.prepare(
    `UPDATE cross_bot_watchdog_leases
     SET sla_deadline_at = ?, heartbeat_at = ?, expires_at = ?, updated_at = ?
     WHERE ask_id = ? AND state IN ('active', 'nudged')`
  )
  const refreshed: WatchdogLeaseRecord[] = []
  for (const queued of queuedLeases) {
    const effectiveSlaMs = resolveLeaseEffectiveSlaMs(db, queued)
    const nextSlaDeadlineAt = Math.max(queued.slaDeadlineAt, now + effectiveSlaMs)
    const nextExpiresAt = now + DEFAULT_LEASE_HEARTBEAT_TTL_MS
    const res = stmt.run(nextSlaDeadlineAt, now, nextExpiresAt, now, queued.askId)
    if (Number(res.changes) > 0) {
      refreshed.push({
        ...queued,
        slaDeadlineAt: nextSlaDeadlineAt,
        heartbeatAt: now,
        expiresAt: nextExpiresAt,
        updatedAt: now
      })
    }
  }
  return refreshed
}

function readWatchdogLeaseRow(db: OrchestrationDb, askId: string): WatchdogLeaseRecord | null {
  return toWatchdogLeaseRecord(
    db.db
      .prepare(`SELECT ${LEASE_SELECT_COLUMNS} FROM cross_bot_watchdog_leases WHERE ask_id = ?`)
      .get(askId)
  )
}

/**
 * Transitions a `paused_auth_challenge` lease back to `active` inside the caller's SQLite write
 * transaction, refreshing `expires_at` and `sla_deadline_at` for primary and queued leases.
 */
export function applyAuthChallengeLeaseResumeInTx(
  db: OrchestrationDb,
  askId: string,
  input: {
    boundTurnId?: string | null
    boundProcessIncarnation?: string | null
    slaOverrideMs?: number
  },
  now: number
): WatchdogLeaseRecord {
  const current = readWatchdogLeaseRow(db, askId)
  if (!current || current.state !== 'paused_auth_challenge') {
    throw new OrchestrationError(
      current ? 'invalid_lease_transition' : 'lease_not_found',
      current
        ? `Lease ${askId} cannot transition from ${current.state} to active.`
        : `Watchdog lease ${askId} was not found.`
    )
  }
  const effectiveSlaMs = resolveLeaseEffectiveSlaMs(db, current, input.slaOverrideMs)
  const nextSlaDeadlineAt = Math.max(current.slaDeadlineAt, now + effectiveSlaMs)
  const nextExpiresAt = now + DEFAULT_LEASE_HEARTBEAT_TTL_MS
  const nextIncarnation =
    input.boundProcessIncarnation !== undefined
      ? input.boundProcessIncarnation
      : current.boundProcessIncarnation
  db.db
    .prepare(
      `UPDATE cross_bot_watchdog_leases
       SET state = 'active', bound_turn_id = ?, bound_process_incarnation = ?,
           lease_epoch = lease_epoch + 1, sla_deadline_at = ?, heartbeat_at = ?,
           expires_at = ?, updated_at = ?
       WHERE ask_id = ? AND state = 'paused_auth_challenge'`
    )
    .run(
      input.boundTurnId ?? null,
      nextIncarnation,
      nextSlaDeadlineAt,
      now,
      nextExpiresAt,
      now,
      askId
    )
  const resumed = readWatchdogLeaseRow(db, askId)!
  refreshSameSessionQueuedLeaseDeadlines(db, resumed, now)
  return resumed
}
