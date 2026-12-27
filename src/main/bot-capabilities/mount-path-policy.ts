import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export function controlPlaneDirectory(userDataPath: string = getProfileUserDataPath()): string {
  return join(userDataPath, 'control-plane')
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue)
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
    return Object.fromEntries(
      entries.map(([key, entryValue]) => [key, canonicalizeValue(entryValue)])
    )
  }
  return value
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value))
}

export function computeCanonicalPayloadDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJsonStringify(value), 'utf8').digest('hex')
}

function expandLeadingHome(rawPath: string, homeDir: string): string {
  if (rawPath === '~') {
    return homeDir
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(homeDir, rawPath.slice(2))
  }
  return rawPath
}

/**
 * Resolves a candidate path using `realpath` on its nearest existing ancestor so symlink escapes
 * through not-yet-created subdirectories are caught deterministically.
 */
export async function resolvePathViaNearestExistingAncestor(
  targetPath: string,
  homeDir: string = homedir()
): Promise<string> {
  const expanded = expandLeadingHome(targetPath.trim(), homeDir)
  const absolute = resolve(expanded)
  const pendingSegments: string[] = []
  let probe = absolute
  while (true) {
    const stat = await lstat(probe).catch(() => null)
    if (stat !== null) {
      const canonicalAncestor = await realpath(probe)
      return pendingSegments.length > 0
        ? join(canonicalAncestor, ...pendingSegments.toReversed())
        : canonicalAncestor
    }
    const parent = dirname(probe)
    if (parent === probe) {
      return absolute
    }
    const leaf = probe.slice(parent.length).replace(/^[\\/]+/, '')
    if (leaf) {
      pendingSegments.push(leaf)
    }
    probe = parent
  }
}

function buildSensitiveControlRoots(homeDir: string, userDataPath: string): string[] {
  return [
    join(homeDir, '.orca'),
    userDataPath,
    join(homeDir, '.ssh'),
    join(homeDir, '.aws'),
    join(homeDir, '.gnupg'),
    join(homeDir, '.config'),
    join(homeDir, '.codex'),
    join(homeDir, '.claude')
  ]
}

function buildSystemWritableBlocklist(platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const programData = process.env.ProgramData || 'C:\\ProgramData'
    return [systemRoot, programFiles, programFilesX86, programData]
  }
  return [
    '/',
    '/etc',
    '/bin',
    '/sbin',
    '/usr',
    '/System',
    '/Library',
    '/private/etc',
    '/var/root',
    '/boot',
    '/dev',
    '/proc',
    '/sys'
  ]
}

function isFilesystemRoot(canonicalPath: string, platform: NodeJS.Platform): boolean {
  const parsedRoot = parse(canonicalPath).root
  if (!parsedRoot) {
    return false
  }
  const normalizedPath = canonicalPath.replace(/[\\/]+$/, '')
  const normalizedRoot = parsedRoot.replace(/[\\/]+$/, '')
  return platform === 'win32'
    ? normalizedPath.toLowerCase() === normalizedRoot.toLowerCase()
    : normalizedPath === normalizedRoot
}

export type MountPathValidationOptions = {
  homeDir?: string
  userDataPath?: string
  platform?: NodeJS.Platform
}

export async function assertAllowedMountPaths(
  mounts: {
    readOnlyPaths?: readonly string[]
    writablePaths?: readonly string[]
  },
  options: MountPathValidationOptions = {}
): Promise<void> {
  const homeDir = options.homeDir ?? homedir()
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  const platform = options.platform ?? process.platform

  const rawSensitive = buildSensitiveControlRoots(homeDir, userDataPath)
  const canonicalSensitive = await Promise.all(
    rawSensitive.map((entry) => resolvePathViaNearestExistingAncestor(entry, homeDir))
  )
  const canonicalSystem = await Promise.all(
    buildSystemWritableBlocklist(platform).map((entry) =>
      resolvePathViaNearestExistingAncestor(entry, homeDir)
    )
  )

  const validateList = async (
    paths: readonly string[] | undefined,
    mode: 'readOnly' | 'writable'
  ) => {
    if (!paths) {
      return
    }
    for (const rawPath of paths) {
      const trimmed = rawPath.trim()
      if (!trimmed || trimmed.includes('\0')) {
        throw new OrchestrationError(
          'disallowed_mount_path',
          `Invalid ${mode} mount path: path must be non-empty and contain no null bytes.`
        )
      }
      const expanded = expandLeadingHome(trimmed, homeDir)
      if (!isAbsolute(expanded)) {
        throw new OrchestrationError(
          'disallowed_mount_path',
          `Mount path "${rawPath}" must be absolute or home-relative.`
        )
      }
      const canonical = await resolvePathViaNearestExistingAncestor(trimmed, homeDir)
      for (const blocked of canonicalSensitive) {
        if (isPathEqualOrUnder(canonical, blocked, platform)) {
          throw new OrchestrationError(
            'disallowed_mount_path',
            `Mount path "${rawPath}" targets a protected credential or control-plane directory.`
          )
        }
        if (mode === 'writable' && isPathEqualOrUnder(blocked, canonical, platform)) {
          throw new OrchestrationError(
            'disallowed_mount_path',
            `Writable mount path "${rawPath}" encompasses a protected credential or control-plane directory.`
          )
        }
      }
      if (mode === 'writable') {
        if (isFilesystemRoot(canonical, platform)) {
          throw new OrchestrationError(
            'disallowed_mount_path',
            `Writable mount path "${rawPath}" cannot be a filesystem root.`
          )
        }
        for (const blockedSystem of canonicalSystem) {
          if (
            isPathEqualOrUnder(canonical, blockedSystem, platform) ||
            isPathEqualOrUnder(blockedSystem, canonical, platform)
          ) {
            throw new OrchestrationError(
              'disallowed_mount_path',
              `Writable mount path "${rawPath}" targets or encompasses a protected system directory.`
            )
          }
        }
      }
    }
  }

  await validateList(mounts.readOnlyPaths, 'readOnly')
  await validateList(mounts.writablePaths, 'writable')
}
