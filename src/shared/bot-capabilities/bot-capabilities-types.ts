export const CLI_COMMAND_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const VAULT_SKILL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const DEFAULT_CLI_VERSION_ARGS: readonly string[] = ['--version']
export const MAX_SKILL_PREVIEW_BYTES = 32 * 1024
export const MAX_SKILL_SUMMARY_LENGTH = 200
export const MAX_SKILL_SUMMARY_KEY_LENGTH = 512

export type SkillSummariesFile = {
  version: 1
  summaries: Record<string, string>
}

export type CliRegistryEntry = {
  command: string
  label: string
  description: string
  versionArgs?: string[]
  docsUrl?: string
  /** Marks external scraping/browser CLIs whose output taints the calling session as external. */
  touchesExternalContent?: boolean
}

export type CliRegistryFile = {
  version: 1
  entries: CliRegistryEntry[]
}

export type BotCliAllowlistFile = {
  version: 1
  commands: string[]
}

export type BotCapabilitySource = 'bot-mounted' | 'global-passive' | 'runtime-inherited' | 'builtin'

export type BotCapabilitySkillOrigin =
  | 'bot-own'
  | 'bot-agent-only'
  | 'linked-project'
  | 'global'
  | 'plugin'
  | 'orca-bundled'
  | 'runtime-bundled'

export type BotSkillCliHint = {
  command: string
  present: boolean
  resolvedPath: string | null
}

export type BotCapabilitySkillEntry = {
  id: string
  name: string
  description: string
  shortDescription?: string
  matchedSummaryKey?: string
  source: BotCapabilitySource
  origin: BotCapabilitySkillOrigin
  displayPath: string
  folderName?: string
  removable: boolean
  mountedFromVault?: boolean
  providerLabel?: string
  cliHints?: BotSkillCliHint[]
}

export type VaultSkillEntry = {
  id: string
  name: string
  description: string
  displayPath: string
}

export type BotCapabilityCliEntry = {
  command: string
  label: string
  description: string
  docsUrl?: string
  touchesExternalContent?: boolean
  versionArgs: string[]
  source: 'bot-mounted'
  present: boolean
  resolvedPath: string | null
  version: string | null
  versionProbeError: string | null
  probedAt: number | null
  removable: boolean
  registered: boolean
}

export type BotCapabilitiesSkillsResult = {
  skills: BotCapabilitySkillEntry[]
  builtins: BotCapabilitySkillEntry[]
  builtinCount: number
}

export type BotCapabilitiesSkillDetail = {
  id: string
  name: string
  description: string
  shortDescription?: string
  matchedSummaryKey?: string
  displayPath: string
  content: string
  truncated: boolean
  cliHints: BotSkillCliHint[]
}

export type BotCapabilitiesCliListResult = {
  entries: BotCapabilityCliEntry[]
}

export type BotCapabilitiesCliProbeResult = {
  command: string
  present: boolean
  resolvedPath: string | null
  version: string | null
  error: string | null
  probedAt: number
}

export type BotCapabilitiesVaultListResult = {
  vaultDir: string
  skills: VaultSkillEntry[]
}

export const CLI_EXECUTION_MODES = ['none', 'allowlist_hooked', 'isolated_workspace_shell'] as const

export type CliExecutionMode = (typeof CLI_EXECUTION_MODES)[number]

export const COMPOSABLE_PROBE_KINDS = [
  'no_secret_leak',
  'artifact_non_empty_clean',
  'json_schema',
  'stateful_ops_receipt',
  'git_worktree_clean_and_test',
  'vault_skill_check_script'
] as const

export type ComposableProbeKind = (typeof COMPOSABLE_PROBE_KINDS)[number]

export const BOT_CAPABILITY_SLA_TIERS = [
  'light',
  'routine_ops',
  'deep_work',
  'heavy_batch'
] as const

export type BotCapabilitySlaTier = (typeof BOT_CAPABILITY_SLA_TIERS)[number]

export const BOT_CAPABILITY_MANDATE_TIERS = [
  'M1_READ_AND_REPORT',
  'M2_REVERSIBLE_ROUTINE',
  'M3_HIGH_IMPACT_GATED'
] as const

export type BotCapabilityMandateTier = (typeof BOT_CAPABILITY_MANDATE_TIERS)[number]

export const BOT_CAPABILITY_APPROVAL_STATUSES = [
  'pending_owner_approval',
  'active',
  'rejected'
] as const

export type BotCapabilityApprovalStatus = (typeof BOT_CAPABILITY_APPROVAL_STATUSES)[number]

export type BotCapabilityBundle = {
  schemaVersion: 3
  botId: string
  routingCard: {
    summary: string
    accepts: string[]
    excludes: string[]
    slaTier: BotCapabilitySlaTier
    slaOverrideMs?: number
  }
  toolkit: {
    cliMode: CliExecutionMode
    authorizedCliCommands: string[]
    relayMcpServers: string[]
    vaultSkillIds: string[]
  }
  mountsAndLocks: {
    readOnlyPaths: string[]
    writablePaths: string[]
    worktreeRepos: string[]
    exclusiveResources: string[]
    orcaBrowserProfiles?: string[]
    secretGrants: string[]
  }
  policyAndProbes: {
    maxMandateTier: BotCapabilityMandateTier
    m1AllowedRpcMethods: string[]
    m2AllowedRpcMethods: string[]
    m3RequiresTwoPhaseGrant: true
    verificationProbes: ComposableProbeKind[]
  }
}

export type BotCapabilityBundleRecord = {
  botId: string
  activeBundle: BotCapabilityBundle | null
  draftBundle: BotCapabilityBundle | null
  approvalStatus: BotCapabilityApprovalStatus
  approvedByPrincipal: string | null
  approvedAt: string | null
  enabled: boolean
  updatedAt: string
}

export type BotCapabilitiesBundleShowResult = {
  botId: string
  record: BotCapabilityBundleRecord | null
}

export type BotCapabilitiesBundleProposeResult = {
  botId: string
  approvalId: string
  payloadDigest: string
  approvalStatus: 'pending_owner_approval'
  expiresAt: number
}
