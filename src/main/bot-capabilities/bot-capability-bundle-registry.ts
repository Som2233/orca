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
let runtimeActiveBundleReader: ActiveCapabilityBundleReader | null = null

export function setRuntimeActiveCapabilityBundleReader(
  reader: ActiveCapabilityBundleReader | null
): void {
  runtimeActiveBundleReader = reader
}

export function getRuntimeActiveCapabilityBundle(botId: string): BotCapabilityBundle | null {
  return runtimeActiveBundleReader ? runtimeActiveBundleReader(botId) : null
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
