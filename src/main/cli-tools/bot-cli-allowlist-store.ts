import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  BotCapabilityBundle,
  BotCapabilityBundleRecord,
  BotCliAllowlistFile,
  CliRegistryEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import { isValidCliCommandName } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  getRuntimeActiveCapabilityBundle,
  getRuntimeCapabilityBundleRecord
} from '../bot-capabilities/bot-capability-bundle-store'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { readCliRegistry } from './cli-registry-store'

export const BOT_CLI_ALLOWLIST_RELATIVE_PATH = join('.orca', 'bot-cli.json')

export function botCliAllowlistFilePath(botHome: string): string {
  return join(botHome, '.orca', 'bot-cli.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export async function readBotCliAllowlist(botHome: string): Promise<BotCliAllowlistFile> {
  const filePath = botCliAllowlistFilePath(botHome)
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.commands)) {
      return { version: 1, commands: [] }
    }
    const commands = new Set<string>()
    for (const item of parsed.commands) {
      if (typeof item === 'string') {
        const trimmed = item.trim()
        if (isValidCliCommandName(trimmed)) {
          commands.add(trimmed)
        }
      }
    }
    return { version: 1, commands: [...commands].sort((a, b) => a.localeCompare(b)) }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { version: 1, commands: [] }
    }
    return { version: 1, commands: [] }
  }
}

async function writeBotCliAllowlist(botHome: string, file: BotCliAllowlistFile): Promise<void> {
  const filePath = botCliAllowlistFilePath(botHome)
  await mkdir(dirname(filePath), { recursive: true })
  const payload = `${JSON.stringify(file, null, 2)}\n`
  await writeFileDurable(durableWriteTempPath(filePath), filePath, payload)
}

export async function addBotCliAuthorization(
  botHome: string,
  command: string,
  userDataPath: string = getProfileUserDataPath()
): Promise<{ command: string; entry: CliRegistryEntry; added: boolean }> {
  const trimmed = command.trim()
  if (!isValidCliCommandName(trimmed)) {
    throw new Error(`Invalid CLI command name: ${trimmed}`)
  }
  const registry = await readCliRegistry(userDataPath)
  const entry = registry.entries.find((candidate) => candidate.command === trimmed)
  if (!entry) {
    throw new Error(
      `CLI command "${trimmed}" is not in the host CLI registry. Register it first with \`orca bot cli registry add ${trimmed}\`.`
    )
  }
  const current = await readBotCliAllowlist(botHome)
  const alreadyPresent = current.commands.includes(trimmed)
  if (!alreadyPresent) {
    const nextCommands = [...current.commands, trimmed].sort((a, b) => a.localeCompare(b))
    await writeBotCliAllowlist(botHome, { version: 1, commands: nextCommands })
  }
  return { command: trimmed, entry, added: !alreadyPresent }
}

export async function removeBotCliAuthorization(
  botHome: string,
  command: string
): Promise<{ command: string; removed: boolean }> {
  const trimmed = command.trim()
  if (!isValidCliCommandName(trimmed)) {
    throw new Error(`Invalid CLI command name: ${trimmed}`)
  }
  const current = await readBotCliAllowlist(botHome)
  const nextCommands = current.commands.filter((existing) => existing !== trimmed)
  const removed = nextCommands.length !== current.commands.length
  if (removed) {
    await writeBotCliAllowlist(botHome, { version: 1, commands: nextCommands })
  }
  return { command: trimmed, removed }
}

export type BotAuthorizedCliResolutionOptions = {
  botId?: string
  activeBundle?: BotCapabilityBundle | null
  bundleRecord?: BotCapabilityBundleRecord | null
  bundleStore?: { getBundleRecord: (botId: string) => BotCapabilityBundleRecord | null }
}

/**
 * Resolves authorized CLI commands with SQLite capability bundle authority taking strict
 * precedence. Once a bot has a SQLite capability bundle record (migrated), legacy
 * `<botHome>/.orca/bot-cli.json` fallback is disabled completely.
 */
export async function resolveBotAuthorizedCliCommands(
  options: BotAuthorizedCliResolutionOptions & { botHome: string }
): Promise<string[]> {
  const record =
    options.bundleRecord !== undefined
      ? options.bundleRecord
      : options.bundleStore && options.botId
        ? options.bundleStore.getBundleRecord(options.botId)
        : options.botId
          ? getRuntimeCapabilityBundleRecord(options.botId)
          : null
  if (record !== null) {
    if (
      !record.enabled ||
      !record.activeBundle ||
      record.activeBundle.toolkit.cliMode === 'none'
    ) {
      return []
    }
    return [...new Set(record.activeBundle.toolkit.authorizedCliCommands)].sort((a, b) =>
      a.localeCompare(b)
    )
  }
  const bundle =
    options.activeBundle !== undefined
      ? options.activeBundle
      : options.botId
        ? getRuntimeActiveCapabilityBundle(options.botId)
        : null
  if (bundle) {
    if (bundle.toolkit.cliMode === 'none') {
      return []
    }
    return [...new Set(bundle.toolkit.authorizedCliCommands)].sort((a, b) => a.localeCompare(b))
  }
  const allowlist = await readBotCliAllowlist(options.botHome)
  return allowlist.commands
}

/** Builds the authorized local CLI context block for a bot session; returns null when none are authorized. */
export async function buildBotAuthorizedCliInstructions(
  botHome: string,
  userDataPath: string = getProfileUserDataPath(),
  options?: BotAuthorizedCliResolutionOptions
): Promise<string | null> {
  const commands = await resolveBotAuthorizedCliCommands({
    botHome,
    botId: options?.botId,
    activeBundle: options?.activeBundle,
    bundleRecord: options?.bundleRecord,
    bundleStore: options?.bundleStore
  })
  if (commands.length === 0) {
    return null
  }
  const registry = await readCliRegistry(userDataPath)
  const byCommand = new Map(registry.entries.map((entry) => [entry.command, entry]))
  const authorized = commands
    .map((command) => byCommand.get(command))
    .filter((entry): entry is CliRegistryEntry => entry !== undefined)
  if (authorized.length === 0) {
    return null
  }
  const collapseLine = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim()
  const lines = authorized.map((entry) => {
    const cleanDescription = collapseLine(entry.description)
    const cleanLabel = collapseLine(entry.label)
    const desc = cleanDescription ? `: ${cleanDescription}` : ''
    const labelPart = cleanLabel && cleanLabel !== entry.command ? `**${cleanLabel}** ` : ''
    return `- ${labelPart}(\`${entry.command}\`)${desc}`
  })
  return [
    '## Authorized Local CLI Tools',
    '',
    'This bot is explicitly authorized to use the following local CLI tools in its sessions:',
    ...lines
  ].join('\n')
}

export async function appendBotAuthorizedCliInstructions(
  base: string | null,
  botHome: string | null | undefined,
  userDataPath: string = getProfileUserDataPath(),
  options?: BotAuthorizedCliResolutionOptions
): Promise<string | null> {
  if (!base || !botHome) {
    return base
  }
  const block = await buildBotAuthorizedCliInstructions(botHome, userDataPath, options)
  return block ? `${base}\n\n${block}` : base
}
