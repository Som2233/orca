import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { runProcess } from '@orca/process-host'
import type {
  BotCapabilitiesCliProbeResult,
  CliRegistryEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  isValidCliCommandName,
  isValidCliVersionArgs,
  sanitizeCliVersionOutput
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { errorMessage } from '#shared/errors/error-message'
import { collapseHomePath } from '#shared/skills/bundled/bundled-skill-locations'
import {
  findCommandsOnLocalPath,
  resolveCommandOnLocalPath
} from '../command-path/command-path-resolver'
import { mergePersistedWindowsPathAsync } from '../pty/environment/windows-environment-path'
import {
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { effectiveVersionArgs } from './cli-registry-store'

const PRESENCE_CACHE_TTL_MS = 20_000
const VERSION_PROBE_TIMEOUT_MS = 2_500
const VERSION_PROBE_MAX_OUTPUT_BYTES = 4_096
const VERSION_PROBE_CONCURRENCY = 3

export type CliPresenceRecord = {
  command: string
  present: boolean
  absolutePath: string | null
  displayPath: string | null
  checkedAt: number
}

export type CliPresenceProbeDeps = {
  now?: () => number
  homeDir?: string
  getEnv?: () => Promise<NodeJS.ProcessEnv>
  findCommands?: (commands: readonly string[], env: NodeJS.ProcessEnv) => Promise<Set<string>>
  resolveCommand?: (command: string, env: NodeJS.ProcessEnv) => Promise<string | null>
}

export type CliVersionProbeDeps = CliPresenceProbeDeps & {
  execFile?: (spec: {
    program: string
    args: readonly string[]
    env: NodeJS.ProcessEnv
    timeoutMs: number
    maxOutputBytes: number
  }) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>
}

const presenceCache = new Map<string, CliPresenceRecord>()
const versionCache = new Map<string, BotCapabilitiesCliProbeResult>()

export function clearCliProbeCaches(): void {
  presenceCache.clear()
  versionCache.clear()
}

export function invalidateCliProbeCache(command: string): void {
  presenceCache.delete(command)
  versionCache.delete(command)
}

export function getCachedCliVersionProbe(command: string): BotCapabilitiesCliProbeResult | null {
  return versionCache.get(command) ?? null
}

async function resolveDefaultEnv(): Promise<NodeJS.ProcessEnv> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  if (process.platform === 'win32') {
    await mergePersistedWindowsPathAsync(env)
    return env
  }
  const guestMounts = await readGuestWindowsDriveMountsAsync()
  if (guestMounts.length === 0) {
    return env
  }
  env.PATH = withoutWindowsDriveMountDirs(env.PATH ?? '', guestMounts)
  return env
}

/** Phase 1: fast PATH presence detection with zero child processes and TTL caching. */
export async function probeCliPresencePhase1(
  commands: readonly string[],
  options: { refresh?: boolean; ttlMs?: number; deps?: CliPresenceProbeDeps } = {}
): Promise<Map<string, CliPresenceRecord>> {
  const deps = options.deps ?? {}
  const now = (deps.now ?? Date.now)()
  const ttlMs = options.ttlMs ?? PRESENCE_CACHE_TTL_MS
  const homeDir = deps.homeDir ?? homedir()
  const uniqueCommands = [...new Set(commands.filter(isValidCliCommandName))]
  const results = new Map<string, CliPresenceRecord>()
  const toProbe: string[] = []

  for (const command of uniqueCommands) {
    const cached = presenceCache.get(command)
    if (!options.refresh && cached && now - cached.checkedAt < ttlMs) {
      results.set(command, cached)
    } else {
      toProbe.push(command)
    }
  }

  if (toProbe.length === 0) {
    return results
  }

  const env = await (deps.getEnv ?? resolveDefaultEnv)()
  const findCommands =
    deps.findCommands ?? ((cmds, currentEnv) => findCommandsOnLocalPath(cmds, { env: currentEnv }))
  const resolveCommand =
    deps.resolveCommand ??
    ((cmd, currentEnv) => resolveCommandOnLocalPath(cmd, { env: currentEnv }))

  const foundSet = await findCommands(toProbe, env)
  const resolvedEntries = await Promise.all(
    toProbe.map(async (command): Promise<CliPresenceRecord> => {
      if (!foundSet.has(command)) {
        return {
          command,
          present: false,
          absolutePath: null,
          displayPath: null,
          checkedAt: now
        }
      }
      const resolved = await resolveCommand(command, env)
      const absolutePath = resolved && isAbsolute(resolved) ? resolved : null
      return {
        command,
        present: absolutePath !== null,
        absolutePath,
        displayPath: absolutePath ? collapseHomePath(absolutePath, homeDir) : null,
        checkedAt: now
      }
    })
  )

  for (const record of resolvedEntries) {
    presenceCache.set(record.command, record)
    results.set(record.command, record)
  }
  return results
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const output: R[] = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      output[current] = await worker(items[current])
    }
  })
  await Promise.all(runners)
  return output
}

/** Phase 2: opt-in version probe for explicitly registered CLIs with absolute resolved paths. */
export async function probeCliVersionsPhase2(
  entries: readonly CliRegistryEntry[],
  options: { refresh?: boolean; deps?: CliVersionProbeDeps } = {}
): Promise<BotCapabilitiesCliProbeResult[]> {
  const deps = options.deps ?? {}
  const nowFn = deps.now ?? Date.now
  const registeredEntries = entries.filter((entry) => isValidCliCommandName(entry.command))
  if (registeredEntries.length === 0) {
    return []
  }

  const presence = await probeCliPresencePhase1(
    registeredEntries.map((entry) => entry.command),
    { refresh: options.refresh, deps }
  )
  const env = await (deps.getEnv ?? resolveDefaultEnv)()
  const execFile =
    deps.execFile ??
    ((spec) =>
      runProcess({
        program: spec.program,
        args: spec.args,
        env: spec.env,
        timeoutMs: spec.timeoutMs,
        maxOutputBytes: spec.maxOutputBytes
      }))

  return runWithConcurrency(registeredEntries, VERSION_PROBE_CONCURRENCY, async (entry) => {
    const probedAt = nowFn()
    const status = presence.get(entry.command)
    if (!status || !status.present || !status.absolutePath || !isAbsolute(status.absolutePath)) {
      const missing: BotCapabilitiesCliProbeResult = {
        command: entry.command,
        present: false,
        resolvedPath: null,
        version: null,
        error: 'Command not found on PATH',
        probedAt
      }
      versionCache.set(entry.command, missing)
      return missing
    }

    const args = effectiveVersionArgs(entry)
    if (!isValidCliVersionArgs(args)) {
      const invalid: BotCapabilitiesCliProbeResult = {
        command: entry.command,
        present: true,
        resolvedPath: status.displayPath,
        version: null,
        error: 'Invalid version arguments',
        probedAt
      }
      versionCache.set(entry.command, invalid)
      return invalid
    }

    try {
      const output = await execFile({
        program: status.absolutePath,
        args,
        env,
        timeoutMs: VERSION_PROBE_TIMEOUT_MS,
        maxOutputBytes: VERSION_PROBE_MAX_OUTPUT_BYTES
      })
      if (output.timedOut) {
        const timedOutResult: BotCapabilitiesCliProbeResult = {
          command: entry.command,
          present: true,
          resolvedPath: status.displayPath,
          version: null,
          error: 'Version check timed out',
          probedAt
        }
        versionCache.set(entry.command, timedOutResult)
        return timedOutResult
      }
      const version =
        sanitizeCliVersionOutput(output.stdout) ?? sanitizeCliVersionOutput(output.stderr)
      const result: BotCapabilitiesCliProbeResult = {
        command: entry.command,
        present: true,
        resolvedPath: status.displayPath,
        version,
        error:
          output.code === 0 ? null : version ? null : `Exited with code ${String(output.code)}`,
        probedAt
      }
      versionCache.set(entry.command, result)
      return result
    } catch (error) {
      const message = errorMessage(error)
      const failed: BotCapabilitiesCliProbeResult = {
        command: entry.command,
        present: true,
        resolvedPath: status.displayPath,
        version: null,
        error: sanitizeCliVersionOutput(message) ?? 'Version check failed',
        probedAt
      }
      versionCache.set(entry.command, failed)
      return failed
    }
  })
}
