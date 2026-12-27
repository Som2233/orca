import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  BotCapabilityApprovalStatus,
  BotCapabilityBundle,
  BotCapabilityBundleRecord,
  BotCapabilitySlaTier
} from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleSchema } from '#shared/rpc-contract/bot-capabilities-params'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { controlPlaneDirectory } from './mount-path-policy'

const SAFE_MIRROR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export type BundleDbRow = {
  bot_id: string
  bundle_json: string
  draft_bundle_json: string | null
  approval_status: BotCapabilityApprovalStatus
  approved_by_principal: string | null
  approved_at: string | null
  enabled: number
  updated_at: string
}

export type ActiveCapabilityBundleReader = (botId: string) => BotCapabilityBundle | null
export type CapabilityBundleRecordReader = (botId: string) => BotCapabilityBundleRecord | null
let runtimeActiveBundleReader: ActiveCapabilityBundleReader | null = null
let runtimeBundleRecordReader: CapabilityBundleRecordReader | null = null

export function setRuntimeActiveCapabilityBundleReader(
  reader: ActiveCapabilityBundleReader | null
): void {
  runtimeActiveBundleReader = reader
  if (reader === null) {
    runtimeBundleRecordReader = null
  }
}

export function setRuntimeCapabilityBundleRecordReader(
  reader: CapabilityBundleRecordReader | null
): void {
  runtimeBundleRecordReader = reader
}

export function registerRuntimeCapabilityBundleStore(
  store: {
    getActiveBundle(botId: string): BotCapabilityBundle | null
    getBundleRecord(botId: string): BotCapabilityBundleRecord | null
  } | null
): void {
  if (store === null) {
    runtimeActiveBundleReader = null
    runtimeBundleRecordReader = null
    return
  }
  runtimeActiveBundleReader = (botId) => store.getActiveBundle(botId)
  runtimeBundleRecordReader = (botId) => store.getBundleRecord(botId)
}

export function getRuntimeActiveCapabilityBundle(botId: string): BotCapabilityBundle | null {
  return runtimeActiveBundleReader ? runtimeActiveBundleReader(botId) : null
}

export function getRuntimeCapabilityBundleRecord(botId: string): BotCapabilityBundleRecord | null {
  return runtimeBundleRecordReader ? runtimeBundleRecordReader(botId) : null
}

/**
 * Resolves a string capability list strictly from SQLite bundle authority when a bot has a
 * bundle record or active bundle, returning `null` only for unmigrated legacy bots.
 */
export function resolveSqlAuthorizedCapabilityList(
  options: {
    botId?: string
    activeBundle?: BotCapabilityBundle | null
    bundleRecord?: BotCapabilityBundleRecord | null
  },
  select: (bundle: BotCapabilityBundle) => readonly string[]
): string[] | null {
  const record =
    options.bundleRecord !== undefined
      ? options.bundleRecord
      : options.botId
        ? getRuntimeCapabilityBundleRecord(options.botId)
        : null
  if (record !== null) {
    if (!record.enabled || !record.activeBundle) {
      return []
    }
    return [...new Set(select(record.activeBundle))].sort((a, b) => a.localeCompare(b))
  }
  const bundle =
    options.activeBundle !== undefined
      ? options.activeBundle
      : options.botId
        ? getRuntimeActiveCapabilityBundle(options.botId)
        : null
  return bundle ? [...new Set(select(bundle))].sort((a, b) => a.localeCompare(b)) : null
}

const VALID_APPROVAL_STATUSES = new Set<string>([
  'draft',
  'pending_owner_approval',
  'active',
  'rejected',
  'superseded'
])

function isBundleApprovalStatus(value: unknown): value is BotCapabilityApprovalStatus {
  return typeof value === 'string' && VALID_APPROVAL_STATUSES.has(value)
}

export function parseBundleDbRow(raw: unknown): BundleDbRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const row = Object.fromEntries(Object.entries(raw))
  if (
    typeof row.bot_id !== 'string' ||
    typeof row.bundle_json !== 'string' ||
    !isBundleApprovalStatus(row.approval_status) ||
    typeof row.enabled !== 'number' ||
    typeof row.updated_at !== 'string'
  ) {
    return null
  }
  return {
    bot_id: row.bot_id,
    bundle_json: row.bundle_json,
    draft_bundle_json: typeof row.draft_bundle_json === 'string' ? row.draft_bundle_json : null,
    approval_status: row.approval_status,
    approved_by_principal:
      typeof row.approved_by_principal === 'string' ? row.approved_by_principal : null,
    approved_at: typeof row.approved_at === 'string' ? row.approved_at : null,
    enabled: row.enabled,
    updated_at: row.updated_at
  }
}

export function controlPlaneBundleMirrorPath(
  botId: string,
  userDataPath: string = getProfileUserDataPath()
): string {
  const safeId = SAFE_MIRROR_ID_PATTERN.test(botId) ? botId : botId.replace(/[^A-Za-z0-9._-]/g, '_')
  return join(controlPlaneDirectory(userDataPath), 'bot-capabilities', `${safeId}.bundle.json`)
}

export async function exportReadOnlyBundleMirror(
  botId: string,
  bundle: BotCapabilityBundle,
  userDataPath: string
): Promise<void> {
  const mirrorPath = controlPlaneBundleMirrorPath(botId, userDataPath)
  await mkdir(dirname(mirrorPath), { recursive: true })
  await writeFileDurable(
    durableWriteTempPath(mirrorPath),
    mirrorPath,
    `${JSON.stringify(bundle, null, 2)}\n`
  )
}

export function parseBundleJson(raw: string | null): BotCapabilityBundle | null {
  if (!raw || raw.trim() === '' || raw.trim() === '{}') {
    return null
  }
  try {
    const parsed = BotCapabilityBundleSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function toBundleRecord(row: BundleDbRow): BotCapabilityBundleRecord {
  const hasApprovedActive = row.approval_status === 'active' || row.approved_at !== null
  return {
    botId: row.bot_id,
    activeBundle: hasApprovedActive ? parseBundleJson(row.bundle_json) : null,
    draftBundle: parseBundleJson(row.draft_bundle_json),
    approvalStatus: row.approval_status,
    approvedByPrincipal: row.approved_by_principal,
    approvedAt: row.approved_at,
    enabled: row.enabled === 1,
    updatedAt: row.updated_at
  }
}

/** Verifies SOUL.md against its captured baseline signature to detect unauthorized tampering. */
export async function verifySoulBaselineIntegrity(
  soulFilePath: string,
  expectedSignature: string
): Promise<{ intact: boolean; actualSignature: string | null }> {
  try {
    const content = await readFile(soulFilePath, 'utf8')
    const actualSignature = getDiskBaselineSignature(content)
    return { intact: actualSignature === expectedSignature, actualSignature }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { intact: false, actualSignature: null }
    }
    throw error
  }
}

export function buildMigratedCapabilityBundle(input: {
  botId: string
  authorizedCliCommands: string[]
  vaultSkillIds: string[]
  defaultSlaTier?: BotCapabilitySlaTier
}): BotCapabilityBundle {
  return {
    schemaVersion: 3,
    botId: input.botId,
    routingCard: {
      summary: '',
      accepts: [],
      excludes: [],
      slaTier: input.defaultSlaTier ?? 'routine_ops'
    },
    toolkit: {
      cliMode: 'isolated_workspace_shell',
      authorizedCliCommands: input.authorizedCliCommands,
      relayMcpServers: [],
      vaultSkillIds: input.vaultSkillIds
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: [],
      worktreeRepos: [],
      exclusiveResources: [],
      secretGrants: []
    },
    policyAndProbes: {
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: ['no_secret_leak']
    }
  }
}
