import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  DEFAULT_CLI_VERSION_ARGS,
  type CliRegistryEntry,
  type CliRegistryFile
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  isValidCliCommandName,
  isValidCliVersionArgs
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

export const CLI_REGISTRY_FILENAME = 'cli-registry.json'

export function cliRegistryFilePath(userDataPath: string = getProfileUserDataPath()): string {
  return join(userDataPath, CLI_REGISTRY_FILENAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function collapseSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function normalizeEntry(raw: unknown): CliRegistryEntry | null {
  if (!isRecord(raw)) {
    return null
  }
  const candidate = raw
  const command = typeof candidate.command === 'string' ? candidate.command.trim() : ''
  if (!isValidCliCommandName(command)) {
    return null
  }
  const rawLabel = typeof candidate.label === 'string' ? collapseSingleLine(candidate.label) : ''
  const label = rawLabel.length > 0 ? rawLabel : command
  const description =
    typeof candidate.description === 'string' ? collapseSingleLine(candidate.description) : ''
  const versionArgs =
    Array.isArray(candidate.versionArgs) &&
    candidate.versionArgs.every((item): item is string => typeof item === 'string') &&
    isValidCliVersionArgs(candidate.versionArgs)
      ? [...candidate.versionArgs]
      : undefined
  const docsUrl =
    typeof candidate.docsUrl === 'string' && candidate.docsUrl.trim().length > 0
      ? candidate.docsUrl.trim()
      : undefined
  const touchesExternalContent =
    typeof candidate.touchesExternalContent === 'boolean'
      ? candidate.touchesExternalContent
      : undefined
  return {
    command,
    label,
    description,
    ...(versionArgs ? { versionArgs } : {}),
    ...(docsUrl ? { docsUrl } : {}),
    ...(touchesExternalContent !== undefined ? { touchesExternalContent } : {})
  }
}

export async function readCliRegistry(
  userDataPath: string = getProfileUserDataPath()
): Promise<CliRegistryFile> {
  const filePath = cliRegistryFilePath(userDataPath)
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
      return { version: 1, entries: [] }
    }
    const byCommand = new Map<string, CliRegistryEntry>()
    for (const item of parsed.entries) {
      const normalized = normalizeEntry(item)
      if (normalized) {
        byCommand.set(normalized.command, normalized)
      }
    }
    return {
      version: 1,
      entries: [...byCommand.values()].sort((a, b) => a.command.localeCompare(b.command))
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { version: 1, entries: [] }
    }
    return { version: 1, entries: [] }
  }
}

async function writeCliRegistry(file: CliRegistryFile, userDataPath: string): Promise<void> {
  const filePath = cliRegistryFilePath(userDataPath)
  await mkdir(dirname(filePath), { recursive: true })
  const payload = `${JSON.stringify(file, null, 2)}\n`
  await writeFileDurable(durableWriteTempPath(filePath), filePath, payload)
}

export type AddCliRegistryInput = {
  command: string
  label?: string
  description?: string
  versionArgs?: string[]
  docsUrl?: string
  touchesExternalContent?: boolean
}

export async function addCliRegistryEntry(
  input: AddCliRegistryInput,
  userDataPath: string = getProfileUserDataPath()
): Promise<CliRegistryEntry> {
  const command = input.command.trim()
  if (!isValidCliCommandName(command)) {
    throw new Error(`Invalid CLI command name: ${command}`)
  }
  const versionArgs =
    input.versionArgs !== undefined
      ? input.versionArgs.map((arg) => arg.trim()).filter(Boolean)
      : undefined
  if (versionArgs !== undefined && !isValidCliVersionArgs(versionArgs)) {
    throw new Error('Invalid version probe arguments')
  }
  const entry: CliRegistryEntry = {
    command,
    label: (input.label ? collapseSingleLine(input.label) : '') || command,
    description: input.description ? collapseSingleLine(input.description) : '',
    ...(versionArgs && versionArgs.length > 0 ? { versionArgs } : {}),
    ...(input.docsUrl?.trim() ? { docsUrl: input.docsUrl.trim() } : {}),
    ...(input.touchesExternalContent !== undefined
      ? { touchesExternalContent: input.touchesExternalContent }
      : {})
  }
  const current = await readCliRegistry(userDataPath)
  const nextEntries = [
    ...current.entries.filter((existing) => existing.command !== command),
    entry
  ].sort((a, b) => a.command.localeCompare(b.command))
  await writeCliRegistry({ version: 1, entries: nextEntries }, userDataPath)
  return entry
}

export async function removeCliRegistryEntry(
  command: string,
  userDataPath: string = getProfileUserDataPath()
): Promise<{ removed: boolean; command: string }> {
  const trimmed = command.trim()
  if (!isValidCliCommandName(trimmed)) {
    throw new Error(`Invalid CLI command name: ${trimmed}`)
  }
  const current = await readCliRegistry(userDataPath)
  const nextEntries = current.entries.filter((entry) => entry.command !== trimmed)
  const removed = nextEntries.length !== current.entries.length
  if (removed) {
    await writeCliRegistry({ version: 1, entries: nextEntries }, userDataPath)
  }
  return { removed, command: trimmed }
}

export function effectiveVersionArgs(entry: Pick<CliRegistryEntry, 'versionArgs'>): string[] {
  return entry.versionArgs && isValidCliVersionArgs(entry.versionArgs)
    ? [...entry.versionArgs]
    : [...DEFAULT_CLI_VERSION_ARGS]
}
