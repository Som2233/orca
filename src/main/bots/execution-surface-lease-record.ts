import type { BotCapabilitySlaTier } from '#shared/bot-capabilities/bot-capabilities-types'
import type { TaskPrimarySurfaceKind } from '../runtime/orchestration/db/orchestration-records'

export type WatchdogLeaseState =
  | 'active'
  | 'nudged'
  | 'paused_auth_challenge'
  | 'interrupted'
  | 'escalated'
  | 'resolved'
  | 'expired'

export type WatchdogLeaseRecord = {
  askId: string
  dispatchId: string | null
  targetBot: string
  targetChatId: string
  paneKey: string | null
  orcaSessionId: string | null
  boundProcessIncarnation: string | null
  boundTurnId: string | null
  primarySurfaceKind: TaskPrimarySurfaceKind
  mountedResourcesJson: string
  surfaceLockKey: string | null
  leaseEpoch: number
  taintedExternal: boolean
  slaTier: BotCapabilitySlaTier
  slaDeadlineAt: number
  heartbeatAt: number
  expiresAt: number
  state: WatchdogLeaseState
  lastFailureDiffFingerprint: string | null
  updatedAt: number
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function parsePrimarySurfaceKind(value: unknown): TaskPrimarySurfaceKind {
  if (
    value === 'chat_only' ||
    value === 'multi_mount_fs' ||
    value === 'exclusive_resource' ||
    value === 'git_worktree'
  ) {
    return value
  }
  return 'chat_only'
}

function parseSlaTier(value: unknown): BotCapabilitySlaTier {
  if (
    value === 'light' ||
    value === 'routine_ops' ||
    value === 'deep_work' ||
    value === 'heavy_batch'
  ) {
    return value
  }
  return 'routine_ops'
}

function parseLeaseState(value: unknown): WatchdogLeaseState {
  if (
    value === 'active' ||
    value === 'nudged' ||
    value === 'paused_auth_challenge' ||
    value === 'interrupted' ||
    value === 'escalated' ||
    value === 'resolved' ||
    value === 'expired'
  ) {
    return value
  }
  return 'active'
}

export function toWatchdogLeaseRecord(raw: unknown): WatchdogLeaseRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const row = Object.fromEntries(Object.entries(raw))
  if (typeof row.ask_id !== 'string') {
    return null
  }
  return {
    askId: row.ask_id,
    dispatchId: optionalString(row.dispatch_id),
    targetBot: String(row.target_bot ?? ''),
    targetChatId: String(row.target_chat_id ?? ''),
    paneKey: optionalString(row.pane_key),
    orcaSessionId: optionalString(row.orca_session_id),
    boundProcessIncarnation: optionalString(row.bound_process_incarnation),
    boundTurnId: optionalString(row.bound_turn_id),
    primarySurfaceKind: parsePrimarySurfaceKind(row.primary_surface_kind),
    mountedResourcesJson: String(row.mounted_resources_json ?? '{}'),
    surfaceLockKey: optionalString(row.surface_lock_key),
    leaseEpoch: Number(row.lease_epoch ?? 1),
    taintedExternal: Number(row.tainted_external ?? 0) === 1,
    slaTier: parseSlaTier(row.sla_tier),
    slaDeadlineAt: Number(row.sla_deadline_at ?? 0),
    heartbeatAt: Number(row.heartbeat_at ?? 0),
    expiresAt: Number(row.expires_at ?? 0),
    state: parseLeaseState(row.state),
    lastFailureDiffFingerprint: optionalString(row.last_failure_diff_fingerprint),
    updatedAt: Number(row.updated_at ?? 0)
  }
}
