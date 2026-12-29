import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import type { BotRequestAsker } from '#shared/bots/bot-acts-for'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { TaskPrimarySurfaceKind } from '../runtime/orchestration/db/orchestration-records'
import type { ScopeAnchorBinding } from './bot-four-layer-router'

export type StagedWritableMountRef = {
  writablePath: string
  stagingDir: string
  dispatchId: string
}

export function inferPrimarySurfaceKind(
  bundle: BotCapabilityBundle | null
): TaskPrimarySurfaceKind {
  if (!bundle) {
    return 'chat_only'
  }
  if (bundle.mountsAndLocks.exclusiveResources.length > 0) {
    return 'exclusive_resource'
  }
  if (
    bundle.mountsAndLocks.writablePaths.length > 0 ||
    bundle.mountsAndLocks.readOnlyPaths.length > 0
  ) {
    return 'multi_mount_fs'
  }
  if (bundle.mountsAndLocks.worktreeRepos.length > 0) {
    return 'git_worktree'
  }
  return 'chat_only'
}

export function resolveTurnSenderPrincipal(
  askedBy: readonly BotRequestAsker[],
  fallbackBotId: string | null | undefined
): string | null {
  const firstAsker = askedBy[0]
  if (firstAsker?.kind === 'owner') {
    return 'orca:owner'
  }
  if (firstAsker?.kind === 'person') {
    return `${firstAsker.source}:${firstAsker.workspaceId ?? ''}:${firstAsker.userId}`
  }
  return fallbackBotId ?? null
}

function parseAnchorBindingRow(raw: unknown): ScopeAnchorBinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const row = Object.fromEntries(Object.entries(raw))
  const anchorType = row.anchor_type
  const boundMandateTier = row.bound_mandate_tier
  if (
    (anchorType !== 'ops_ticket' &&
      anchorType !== 'slack_thread' &&
      anchorType !== 'feishu_thread' &&
      anchorType !== 'telegram_topic' &&
      anchorType !== 'bot_item' &&
      anchorType !== 'linear_issue' &&
      anchorType !== 'github_pr' &&
      anchorType !== 'github_issue') ||
    (boundMandateTier !== 'M1_READ_AND_REPORT' &&
      boundMandateTier !== 'M2_REVERSIBLE_ROUTINE' &&
      boundMandateTier !== 'M3_HIGH_IMPACT_GATED') ||
    typeof row.anchor_key !== 'string' ||
    typeof row.owner_principal !== 'string' ||
    typeof row.target_bot !== 'string' ||
    typeof row.target_chat_id !== 'string'
  ) {
    return null
  }
  let allowedPrincipals: string[] = []
  if (typeof row.allowed_principals_json === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.allowed_principals_json)
      if (Array.isArray(parsed)) {
        allowedPrincipals = parsed.filter((item): item is string => typeof item === 'string')
      }
    } catch {
      allowedPrincipals = []
    }
  }
  return {
    anchorType,
    anchorKey: row.anchor_key,
    programId: typeof row.program_id === 'string' ? row.program_id : null,
    scopeKey: typeof row.scope_key === 'string' ? row.scope_key : null,
    ownerPrincipal: row.owner_principal,
    allowedPrincipals,
    boundMandateTier,
    targetBot: row.target_bot,
    targetChatId: row.target_chat_id
  }
}

export function findActiveAnchorBinding(
  db: OrchestrationDb,
  anchorKey: string | null | undefined
): ScopeAnchorBinding | null {
  if (!anchorKey) {
    return null
  }
  const raw = db.db
    .prepare(
      `SELECT anchor_type, anchor_key, program_id, scope_key, owner_principal,
              allowed_principals_json, bound_mandate_tier, target_bot, target_chat_id
       FROM scope_anchor_bindings
       WHERE anchor_key = ? AND status = 'active'
       LIMIT 1`
    )
    .get(anchorKey)
  return parseAnchorBindingRow(raw)
}

export const QUEUED_SURFACE_LOCK_KEY_FIELD = 'queuedSurfaceLockKey'
export const SLA_OVERRIDE_MS_FIELD = 'slaOverrideMs'

export function parseSlaOverrideMs(mountedResourcesJson: string): number | null {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const raw = Object.fromEntries(Object.entries(parsed))[SLA_OVERRIDE_MS_FIELD]
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null
  } catch {
    return null
  }
}

export function parseWritablePathsFromLease(mountedResourcesJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return []
    }
    const list = Object.fromEntries(Object.entries(parsed)).writablePaths
    return Array.isArray(list)
      ? list.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
        )
      : []
  } catch {
    return []
  }
}

export function parseQueuedSurfaceLockKey(mountedResourcesJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const raw = Object.fromEntries(Object.entries(parsed))[QUEUED_SURFACE_LOCK_KEY_FIELD]
    return typeof raw === 'string' && raw.trim().length > 0 ? raw : null
  } catch {
    return null
  }
}

export function stripQueuedSurfaceLockKey(mountedResourcesJson: string): string {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return mountedResourcesJson
    }
    const cleaned = Object.fromEntries(
      Object.entries(parsed).filter(([key]) => key !== QUEUED_SURFACE_LOCK_KEY_FIELD)
    )
    return JSON.stringify(cleaned)
  } catch {
    return mountedResourcesJson
  }
}

export function parseStagedWritableDirs(mountedResourcesJson: string): StagedWritableMountRef[] {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return []
    }
    const staged = Object.fromEntries(Object.entries(parsed)).stagedWritableDirs
    if (!Array.isArray(staged)) {
      return []
    }
    const result: StagedWritableMountRef[] = []
    for (const item of staged) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        continue
      }
      const entry = Object.fromEntries(Object.entries(item))
      if (
        typeof entry.writablePath === 'string' &&
        typeof entry.stagingDir === 'string' &&
        typeof entry.dispatchId === 'string'
      ) {
        result.push({
          writablePath: entry.writablePath,
          stagingDir: entry.stagingDir,
          dispatchId: entry.dispatchId
        })
      }
    }
    return result
  } catch {
    return []
  }
}
