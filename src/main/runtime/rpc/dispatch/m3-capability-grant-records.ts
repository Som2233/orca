// Row mapping, origin checks, and types for M3 two-phase commit capability grants (SRC-14).
import type { M3FinalCommitGate, M3GrantMode } from '#shared/programs/standing-program-types'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'

export const DEFAULT_M3_GRANT_TTL_MS = 15 * 60 * 1000

export const HUMAN_HANDOFF_ACTION_CLASSES: ReadonlySet<string> = new Set([
  'funds_payment',
  'payment',
  'checkout',
  'billing_renewal',
  'renewal',
  'funds_transfer',
  'transfer',
  'permanent_delete',
  'account_delete'
])

const PAYMENT_GATEWAY_HOST_PATTERNS: readonly RegExp[] = [
  /(^|\.)checkout\.stripe\.com$/i,
  /(^|\.)js\.stripe\.com$/i,
  /(^|\.)paypal\.com$/i,
  /(^|\.)pay\.google\.com$/i,
  /(^|\.)checkout\.adyen\.com$/i,
  /(^|\.)alipay\.com$/i,
  /(^|\.)pay\.weixin\.qq\.com$/i
]

export type M3CapabilityGrantRecord = {
  grantToken: string
  grantMode: M3GrantMode
  dispatchId: string
  askId: string
  targetBot: string
  actionDigest: string | null
  allowedResourceKey: string | null
  allowedOrigins: string[]
  allowedActionClasses: string[]
  maxWriteOps: number
  usedWriteOps: number
  finalCommitGate: M3FinalCommitGate
  actionSummary: string
  approvedByPrincipal: string
  issuedAt: number
  expiresAt: number
  consumedAt: number | null
  revokedReason: string | null
}

const M3_GRANT_SELECT = `grant_token, grant_mode, dispatch_id, ask_id, target_bot, action_digest,
  allowed_resource_key, allowed_origins_json, allowed_action_classes_json, max_write_ops,
  used_write_ops, final_commit_gate, action_summary, approved_by_principal, issued_at,
  expires_at, consumed_at, revoked_reason`

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function parseGrantMode(value: unknown): M3GrantMode {
  return value === 'bounded_ui_lease' ? 'bounded_ui_lease' : 'single_api'
}

function parseFinalCommitGate(value: unknown): M3FinalCommitGate {
  return value === 'bounded_lease_only' ? 'bounded_lease_only' : 'checkout_handoff_to_human'
}

function toGrantRecord(row: Record<string, unknown>): M3CapabilityGrantRecord {
  return {
    grantToken: String(row.grant_token),
    grantMode: parseGrantMode(row.grant_mode),
    dispatchId: String(row.dispatch_id),
    askId: String(row.ask_id),
    targetBot: String(row.target_bot),
    actionDigest: nullableString(row.action_digest),
    allowedResourceKey: nullableString(row.allowed_resource_key),
    allowedOrigins: parseStringArray(row.allowed_origins_json),
    allowedActionClasses: parseStringArray(row.allowed_action_classes_json),
    maxWriteOps: Number(row.max_write_ops),
    usedWriteOps: Number(row.used_write_ops),
    finalCommitGate: parseFinalCommitGate(row.final_commit_gate),
    actionSummary: String(row.action_summary),
    approvedByPrincipal: String(row.approved_by_principal),
    issuedAt: Number(row.issued_at),
    expiresAt: Number(row.expires_at),
    consumedAt:
      row.consumed_at === null || row.consumed_at === undefined ? null : Number(row.consumed_at),
    revokedReason: nullableString(row.revoked_reason)
  }
}

export function getM3Grant(
  db: OrchestrationDb,
  grantToken: string
): M3CapabilityGrantRecord | null {
  const row = db.db
    .prepare(`SELECT ${M3_GRANT_SELECT} FROM m3_capability_grants WHERE grant_token = ?`)
    .get(grantToken)
  if (!row || typeof row !== 'object') {
    return null
  }
  return toGrantRecord(row)
}

export function normalizeOrigin(
  rawUrlOrOrigin: string
): { origin: string; hostname: string } | null {
  try {
    const parsed = new URL(rawUrlOrOrigin)
    return { origin: parsed.origin.toLowerCase(), hostname: parsed.hostname.toLowerCase() }
  } catch {
    return null
  }
}

export function isPaymentGatewayHostname(hostname: string): boolean {
  return PAYMENT_GATEWAY_HOST_PATTERNS.some((pattern) => pattern.test(hostname))
}
