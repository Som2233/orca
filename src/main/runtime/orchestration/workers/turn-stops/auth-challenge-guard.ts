// External content taint stamping and channel-neutral 2FA/auth-challenge lease freeze (SRC-18).
import { randomUUID } from 'node:crypto'
import { computeCanonicalPayloadDigest } from '../../../../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../../../../bot-capabilities/security-approval-verification'
import {
  getWatchdogLease,
  pauseForAuthChallenge,
  resumeFromAuthChallenge,
  type WatchdogLeaseRecord
} from '../../../../bots/execution-surface-provisioner'
import { cancelSameSessionWatchdogTimers } from '../../../../bots/execution-surface-session-fencing'
import { markLeaseTaintedExternal } from '../../../../bots/tool-relay/authorized-cli-executor'
import { transcribePitfallNote } from '../../../../memory/event-note-transcriber'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { sessionCallerOf } from '../../addressing/orchestration-caller-identity'

export { markLeaseTaintedExternal as markSessionTaintedExternal }

const AUTH_CHALLENGE_STATUS_CODES: ReadonlySet<number> = new Set([401, 403, 429])
const AUTH_CHALLENGE_PATTERNS: readonly RegExp[] = [
  /\b(?:2fa|two[- ]factor|mfa|one[- ]time[- ](?:code|password)|otp)\b/i,
  /\b(?:captcha|recaptcha|hcaptcha|turnstile|verify you are human|are you a robot)\b/i,
  /\b(?:rate[- ]limit(?:ed)?|too many requests|http\s*(?:401|403|429)|status\s*(?:401|403|429))\b/i,
  /\b(?:auth_challenge|login required|sign in to continue|session expired|scan qr)\b/i
]

const CHALLENGE_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000

export type AuthChallengeSignal = {
  statusCode?: number | null
  text?: string | null
  url?: string | null
}

export type DetectedAuthChallenge = {
  detected: boolean
  reason: string | null
  statusCode: number | null
}

/** Detects 2FA, CAPTCHA, or HTTP 401/403/429 challenge frames channel-neutrally. */
export function detectAuthOrRateLimitChallenge(signal: AuthChallengeSignal): DetectedAuthChallenge {
  if (typeof signal.statusCode === 'number' && AUTH_CHALLENGE_STATUS_CODES.has(signal.statusCode)) {
    return {
      detected: true,
      reason: `http_${signal.statusCode}_challenge`,
      statusCode: signal.statusCode
    }
  }
  const haystack = `${signal.url ?? ''}\n${signal.text ?? ''}`
  for (const pattern of AUTH_CHALLENGE_PATTERNS) {
    const match = pattern.exec(haystack)
    if (match) {
      return {
        detected: true,
        reason: `auth_challenge:${match[0].toLowerCase()}`,
        statusCode: signal.statusCode ?? null
      }
    }
  }
  return { detected: false, reason: null, statusCode: signal.statusCode ?? null }
}

export type FreezeLeaseForAuthChallengeInput = {
  askId: string
  reason: string
  channel: 'external_cli' | 'builtin_browser' | 'connector_gateway'
  detail?: string
  scopeKey?: string
  memoryRoot?: string
  originSessionId?: string | null
  now?: number
}

export type FreezeLeaseForAuthChallengeResult = {
  lease: WatchdogLeaseRecord
  approvalId: string
  frozenEpoch: number
}

/**
 * Synchronously freezes an active lease on 2FA/CAPTCHA/401/403/429 challenge:
 * - transitions `state = 'paused_auth_challenge'`, `bound_turn_id = NULL`, `lease_epoch + 1`
 * - keeps `surface_lock_key` held to block concurrent or cron retries
 * - inserts a desktop-only L2 request in `security_approval_requests` (`mirror_to_external_im = 0`)
 */
export async function freezeLeaseForAuthChallenge(
  db: OrchestrationDb,
  input: FreezeLeaseForAuthChallengeInput
): Promise<FreezeLeaseForAuthChallengeResult> {
  const now = input.now ?? Date.now()
  const approvalId = `apr_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const frozen = runLifecycleWriteTransaction(db.db, 'freeze_lease_auth_challenge', () => {
    const current = getWatchdogLease(db, input.askId)
    const lease =
      current?.state === 'paused_auth_challenge'
        ? current
        : pauseForAuthChallenge(db, input.askId, now)
    const cardPayload = {
      kind: 'auth_challenge_resume',
      askId: lease.askId,
      dispatchId: lease.dispatchId,
      targetBot: lease.targetBot,
      surfaceLockKey: lease.surfaceLockKey,
      frozenEpoch: lease.leaseEpoch,
      channel: input.channel,
      reason: input.reason,
      detail: input.detail ?? null
    }
    insertPendingSecurityApproval(db, {
      approvalId,
      approvalKind: 'm3_action_grant',
      targetRefId: lease.askId,
      payloadDigest: computeCanonicalPayloadDigest(cardPayload),
      decisionCardJson: JSON.stringify(cardPayload),
      originSessionId: input.originSessionId ?? lease.orcaSessionId,
      expiresAt: now + CHALLENGE_APPROVAL_TTL_MS,
      createdAt: now
    })
    return lease
  })
  cancelSameSessionWatchdogTimers(db, frozen)

  const resolvedScopeKey =
    input.scopeKey?.trim() || (frozen.targetBot ? `bot-${frozen.targetBot}` : '')
  if (resolvedScopeKey) {
    await transcribePitfallNote({
      scope: resolvedScopeKey,
      reason: 'auth_or_rate_limit_challenge',
      summary: `Auth/rate-limit challenge frozen on ${frozen.surfaceLockKey ?? frozen.askId}: ${input.reason}`,
      evidenceLines: [
        `channel=${input.channel}`,
        `leaseEpoch=${frozen.leaseEpoch}`,
        ...(input.detail ? [input.detail] : [])
      ],
      callerSessionId: frozen.orcaSessionId,
      dispatchId: frozen.dispatchId,
      askId: frozen.askId,
      db,
      memoryRoot: input.memoryRoot,
      now: new Date(now)
    }).catch(() => undefined)
  }

  return { lease: frozen, approvalId, frozenEpoch: frozen.leaseEpoch }
}

/** Resumes a paused auth-challenge lease on the same session with a new turn and `lease_epoch + 1`. */
export function resumeLeaseAfterAuthChallenge(
  db: OrchestrationDb,
  input: {
    askId: string
    newTurnId: string
    newProcessIncarnation?: string | null
    slaOverrideMs?: number
    now?: number
  }
): WatchdogLeaseRecord {
  return resumeFromAuthChallenge(db, input.askId, {
    boundTurnId: input.newTurnId,
    boundProcessIncarnation: input.newProcessIncarnation,
    slaOverrideMs: input.slaOverrideMs,
    now: input.now
  })
}

/**
 * Inspects a built-in browser RPC outcome for external content tainting and 2FA/401/403/429
 * challenge frames, synchronously freezing the session's lease when a challenge is detected.
 */
export async function observeBrowserResponseForHarness(
  db: OrchestrationDb,
  sessionId: string | null | undefined,
  response: unknown,
  now = Date.now()
): Promise<{ tainted: boolean; frozen: FreezeLeaseForAuthChallengeResult | null }> {
  if (!sessionId) {
    return { tainted: false, frozen: null }
  }
  const activeLease = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ? AND state IN ('active', 'nudged')
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(sessionId)
  if (!activeLease || typeof activeLease.ask_id !== 'string') {
    return { tainted: false, frozen: null }
  }
  const askId = activeLease.ask_id
  markLeaseTaintedExternal(db, { askId, orcaSessionId: sessionId }, now)
  const record =
    typeof response === 'object' && response !== null && !Array.isArray(response)
      ? Object.fromEntries(Object.entries(response))
      : null
  const statusCode =
    typeof record?.status === 'number'
      ? record.status
      : typeof record?.statusCode === 'number'
        ? record.statusCode
        : null
  const url = typeof record?.url === 'string' ? record.url : null
  const text =
    typeof response === 'string' ? response : record ? JSON.stringify(record).slice(0, 8_000) : ''
  const detected = detectAuthOrRateLimitChallenge({ statusCode, url, text })
  if (!detected.detected) {
    return { tainted: true, frozen: null }
  }
  const frozen = await freezeLeaseForAuthChallenge(db, {
    askId,
    reason: detected.reason ?? 'auth_challenge',
    channel: 'builtin_browser',
    detail: url ?? undefined,
    originSessionId: sessionId,
    now
  })
  return { tainted: true, frozen }
}

/** Synchronously freezes an active lease when a connector gateway responds with 401/403/429. */
export async function observeConnectorChallengeForHarness(
  runtime: { getOrchestrationDb?: () => OrchestrationDb },
  sessionId: string,
  statusCode: number | null | undefined,
  detail?: string
): Promise<FreezeLeaseForAuthChallengeResult | null> {
  const detected = detectAuthOrRateLimitChallenge({ statusCode, text: detail })
  if (!detected.detected || typeof runtime.getOrchestrationDb !== 'function') {
    return null
  }
  const db = runtime.getOrchestrationDb()
  const activeLease = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ? AND state IN ('active', 'nudged')
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(sessionId)
  if (!activeLease || typeof activeLease.ask_id !== 'string') {
    return null
  }
  return freezeLeaseForAuthChallenge(db, {
    askId: activeLease.ask_id,
    reason: detected.reason ?? 'auth_challenge',
    channel: 'connector_gateway',
    detail,
    originSessionId: sessionId
  })
}

/** Tracks built-in browser RPC results for external tainting and 2FA/401/403/429 lock freeze. */
export async function trackBrowserRpcResponse<T>(
  ctx: {
    runtime: { getOrchestrationDb?: () => OrchestrationDb }
    orchestrationCaller?: Parameters<typeof sessionCallerOf>[0]
  },
  result: T
): Promise<T> {
  const sessionId = sessionCallerOf(ctx.orchestrationCaller)?.sessionId
  if (sessionId && typeof ctx.runtime.getOrchestrationDb === 'function') {
    await observeBrowserResponseForHarness(ctx.runtime.getOrchestrationDb(), sessionId, result)
  }
  return result
}
