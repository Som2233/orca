// Unguessable per-launch caller token registry and active-turn fencing verification for SRC-14.
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../bots/execution-surface-provisioner'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  resolveSessionCallerToken,
  type SessionCallerTokenBinding
} from './caller-session-token-store'

export {
  clearSessionCallerTokenRegistry,
  getLatestCallerTokenBindingForSession,
  getLatestCallerTokenForSessionLaunch,
  hasAnyIssuedCallerToken,
  hasIssuedCallerTokenForOtherBot,
  hasIssuedCallerTokenForSession,
  issueSessionCallerToken,
  listIssuedCallerTokenSessionIds,
  ORCA_SESSION_CALLER_TOKEN_ENV,
  resolveSessionCallerToken,
  revokeCallerTokensForSession,
  revokeSessionCallerToken,
  type SessionCallerTokenBinding
} from './caller-session-token-store'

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
  if (!host || typeof host.hasSession !== 'function' || !host.hasSession(orcaSessionId)) {
    return { structured: false, activeTurnId: null }
  }
  const turnId =
    typeof host.publishedWork === 'function'
      ? (host.publishedWork(orcaSessionId)?.activeTurn?.turnId ?? null)
      : null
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
       ORDER BY
         CASE state
           WHEN 'paused_auth_challenge' THEN 0
           WHEN 'escalated' THEN 0
           WHEN 'expired' THEN 0
           WHEN 'interrupted' THEN 0
           WHEN 'active' THEN 1
           WHEN 'nudged' THEN 1
           ELSE 2
         END ASC,
         CASE WHEN state IN ('active', 'nudged') AND surface_lock_key IS NOT NULL THEN 0 ELSE 1 END ASC,
         updated_at DESC,
         rowid DESC
       LIMIT 1`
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

  const explicitAskId = input.askId ?? binding.askId
  const lease = findActiveLeaseForSession(db, binding.orcaSessionId, explicitAskId)
  const activeTurn = resolveRpcCallerActiveTurn(binding.orcaSessionId, input.hostOverride)
  if (!lease) {
    return { binding, lease: null, activeTurn }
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

  // Session-level tokens (not bound to a specific ask or lease epoch) may continue after a prior
  // ask resolved cleanly (e.g. acceptance reply followed by final reply). Keep the resolved lease
  // provenance (dispatchId, targetChatId, targetBot) so task-level M1 and observe-phase limits
  // remain enforced while exclusive surfaceLockKey claims stay gated to active/nudged leases.
  if (!explicitAskId && input.expectedLeaseEpoch == null && lease.state === 'resolved') {
    return { binding, lease, activeTurn }
  }

  if (
    lease.state === 'paused_auth_challenge' ||
    lease.state === 'escalated' ||
    lease.state === 'interrupted' ||
    lease.state === 'resolved' ||
    lease.state === 'expired'
  ) {
    throw new OrchestrationError(
      'stale_fencing_token',
      `Lease ${lease.askId} is in state "${lease.state}" (epoch ${lease.leaseEpoch}); caller request is fenced.`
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
