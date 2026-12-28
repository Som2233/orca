// Unguessable per-launch caller token registry and active-turn fencing verification for SRC-14.
import { createHash, randomBytes } from 'node:crypto'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../bots/execution-surface-provisioner'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../orchestration/orchestration-error'

export const ORCA_SESSION_CALLER_TOKEN_ENV = 'ORCA_SESSION_CALLER_TOKEN'

export type SessionCallerTokenBinding = {
  orcaSessionId: string
  processIncarnation: string
  botId: string | null
  askId: string | null
  dispatchId: string | null
  issuedAt: number
}

const MAX_CALLER_TOKENS = 4_096
const callerTokenStore = new Map<string, SessionCallerTokenBinding>()
const latestRawTokenBySession = new Map<string, string>()

function hashCallerToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex')
}

export function issueSessionCallerToken(input: {
  orcaSessionId: string
  processIncarnation: string
  botId?: string | null
  askId?: string | null
  dispatchId?: string | null
  now?: number
}): { token: string; tokenHash: string; binding: SessionCallerTokenBinding } {
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashCallerToken(token)
  const binding: SessionCallerTokenBinding = {
    orcaSessionId: input.orcaSessionId,
    processIncarnation: input.processIncarnation,
    botId: input.botId ?? null,
    askId: input.askId ?? null,
    dispatchId: input.dispatchId ?? null,
    issuedAt: input.now ?? Date.now()
  }
  if (callerTokenStore.size >= MAX_CALLER_TOKENS) {
    const oldest = callerTokenStore.keys().next().value
    if (oldest !== undefined) {
      const oldestBinding = callerTokenStore.get(oldest)
      callerTokenStore.delete(oldest)
      if (oldestBinding) {
        const latestRaw = latestRawTokenBySession.get(oldestBinding.orcaSessionId)
        if (latestRaw !== undefined && hashCallerToken(latestRaw) === oldest) {
          latestRawTokenBySession.delete(oldestBinding.orcaSessionId)
        }
      }
    }
  }
  callerTokenStore.set(tokenHash, binding)
  latestRawTokenBySession.set(input.orcaSessionId, token)
  return { token, tokenHash, binding }
}

export function hasIssuedCallerTokenForSession(orcaSessionId: string | null | undefined): boolean {
  const trimmed = orcaSessionId?.trim()
  if (!trimmed) {
    return false
  }
  for (const entry of callerTokenStore.values()) {
    if (entry.orcaSessionId === trimmed) {
      return true
    }
  }
  return false
}

export function getLatestCallerTokenBindingForSession(
  orcaSessionId: string | null | undefined
): SessionCallerTokenBinding | null {
  const trimmed = orcaSessionId?.trim()
  if (!trimmed) {
    return null
  }
  let latest: SessionCallerTokenBinding | null = null
  for (const entry of callerTokenStore.values()) {
    if (entry.orcaSessionId === trimmed && (!latest || entry.issuedAt >= latest.issuedAt)) {
      latest = entry
    }
  }
  return latest
}

export function getLatestCallerTokenForSessionLaunch(
  orcaSessionId: string | null | undefined
): string | null {
  const trimmed = orcaSessionId?.trim()
  if (!trimmed) {
    return null
  }
  const raw = latestRawTokenBySession.get(trimmed)
  if (raw === undefined) {
    return null
  }
  if (!callerTokenStore.has(hashCallerToken(raw))) {
    latestRawTokenBySession.delete(trimmed)
    return null
  }
  return raw
}

export function resolveSessionCallerToken(
  rawToken: string | null | undefined
): SessionCallerTokenBinding | null {
  if (!rawToken || typeof rawToken !== 'string') {
    return null
  }
  const trimmed = rawToken.trim()
  if (!trimmed) {
    return null
  }
  return callerTokenStore.get(hashCallerToken(trimmed)) ?? null
}

export function revokeSessionCallerToken(rawToken: string): boolean {
  if (!rawToken) {
    return false
  }
  const tokenHash = hashCallerToken(rawToken.trim())
  const existing = callerTokenStore.get(tokenHash)
  const deleted = callerTokenStore.delete(tokenHash)
  if (deleted && existing) {
    const latestRaw = latestRawTokenBySession.get(existing.orcaSessionId)
    if (latestRaw !== undefined && hashCallerToken(latestRaw) === tokenHash) {
      latestRawTokenBySession.delete(existing.orcaSessionId)
    }
  }
  return deleted
}

export function revokeCallerTokensForSession(orcaSessionId: string): number {
  let removed = 0
  latestRawTokenBySession.delete(orcaSessionId)
  for (const [hash, entry] of callerTokenStore.entries()) {
    if (entry.orcaSessionId === orcaSessionId) {
      callerTokenStore.delete(hash)
      removed += 1
    }
  }
  return removed
}

export function clearSessionCallerTokenRegistry(): void {
  callerTokenStore.clear()
  latestRawTokenBySession.clear()
}

export type ResolvedCallerActiveTurn = {
  structured: boolean
  activeTurnId: string | null
}

/** Resolves live activeTurnId via StructuredAgentSessionHost; non-structured PTY falls back to null. */
export function resolveRpcCallerActiveTurn(
  orcaSessionId: string,
  hostOverride?: {
    hasSession: (sessionId: string) => boolean
    publishedWork: (sessionId: string) => { activeTurn?: { turnId?: string } | null } | undefined
  } | null
): ResolvedCallerActiveTurn {
  const host = hostOverride === undefined ? getStructuredAgentSessionHost() : hostOverride
  if (!host || !host.hasSession(orcaSessionId)) {
    return { structured: false, activeTurnId: null }
  }
  const turnId = host.publishedWork(orcaSessionId)?.activeTurn?.turnId ?? null
  return { structured: true, activeTurnId: turnId }
}

export type CallerFencingVerificationInput = {
  callerToken?: string | null
  expectedLeaseEpoch?: number | null
  askId?: string | null
  requireCallerToken?: boolean
  hostOverride?: {
    hasSession: (sessionId: string) => boolean
    publishedWork: (sessionId: string) => { activeTurn?: { turnId?: string } | null } | undefined
  } | null
}

export type VerifiedCallerLeaseContext = {
  binding: SessionCallerTokenBinding | null
  lease: WatchdogLeaseRecord | null
  activeTurn: ResolvedCallerActiveTurn | null
}

function findActiveLeaseForSession(
  db: OrchestrationDb,
  orcaSessionId: string,
  askId?: string | null
): WatchdogLeaseRecord | null {
  if (askId) {
    return getWatchdogLease(db, askId)
  }
  const row = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ?
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(orcaSessionId)
  return row && typeof row.ask_id === 'string' ? getWatchdogLease(db, row.ask_id) : null
}

/**
 * Verifies caller token hash -> (orcaSessionId, processIncarnation), live activeTurnId (or
 * process-incarnation fallback for non-structured PTY), and lease_epoch against SQLite.
 */
export function verifyCallerFencingAgainstLease(
  db: OrchestrationDb,
  input: CallerFencingVerificationInput
): VerifiedCallerLeaseContext {
  const rawToken = input.callerToken?.trim()
  if (!rawToken) {
    if (input.requireCallerToken) {
      throw new OrchestrationError(
        'invalid_caller_token',
        'Missing required Orca session caller token.'
      )
    }
    const lease = input.askId ? getWatchdogLease(db, input.askId) : null
    return { binding: null, lease, activeTurn: null }
  }

  const binding = resolveSessionCallerToken(rawToken)
  if (!binding) {
    throw new OrchestrationError(
      'invalid_caller_token',
      'Orca session caller token is invalid or has been revoked.'
    )
  }

  const lease = findActiveLeaseForSession(db, binding.orcaSessionId, input.askId ?? binding.askId)
  const activeTurn = resolveRpcCallerActiveTurn(binding.orcaSessionId, input.hostOverride)
  if (!lease) {
    return { binding, lease: null, activeTurn }
  }

  if (
    lease.state === 'paused_auth_challenge' ||
    lease.state === 'escalated' ||
    lease.state === 'resolved' ||
    lease.state === 'expired'
  ) {
    throw new OrchestrationError(
      'stale_fencing_token',
      `Lease ${lease.askId} is in state "${lease.state}" (epoch ${lease.leaseEpoch}); caller request is fenced.`
    )
  }

  if (
    lease.boundProcessIncarnation !== null &&
    lease.boundProcessIncarnation !== binding.processIncarnation
  ) {
    throw new OrchestrationError(
      'stale_fencing_token',
      `Process incarnation mismatch for lease ${lease.askId}: expected ${lease.boundProcessIncarnation}.`
    )
  }

  if (input.expectedLeaseEpoch != null && input.expectedLeaseEpoch !== lease.leaseEpoch) {
    throw new OrchestrationError(
      'stale_fencing_token',
      `Lease epoch mismatch for lease ${lease.askId}: caller presented ${input.expectedLeaseEpoch}, current is ${lease.leaseEpoch}.`
    )
  }

  if (lease.boundTurnId !== null) {
    if (activeTurn.structured && activeTurn.activeTurnId !== lease.boundTurnId) {
      throw new OrchestrationError(
        'stale_fencing_token',
        `Active turn mismatch for lease ${lease.askId}: expected turn ${lease.boundTurnId}.`
      )
    }
    if (!activeTurn.structured && lease.boundProcessIncarnation === null) {
      throw new OrchestrationError(
        'stale_fencing_token',
        `Lease ${lease.askId} requires an active turn binding that cannot be verified.`
      )
    }
  }

  return { binding, lease, activeTurn }
}
