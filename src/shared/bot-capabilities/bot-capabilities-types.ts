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
