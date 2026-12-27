import { cp, lstat, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type {
  BotCapabilityBundle,
  BotCapabilityBundleRecord,
  VaultSkillEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  isPathEqualOrUnder,
  isValidVaultSkillId
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { collapseHomePath } from '#shared/skills/bundled/bundled-skill-locations'
import {
  declaredSkillMetadata,
  summarizeSkillMarkdown
} from '#shared/skills/discovery/skill-metadata'
import { resolveSqlAuthorizedCapabilityList } from './bot-capability-bundle-registry'
import { linkBotOwnSkills } from '../bots/bot-own-skills'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'

export const SKILL_VAULT_DIRNAME = 'skill-vault'
export const BOT_SKILL_MOUNTS_FILENAME = 'bot-skill-mounts.json'

export type BotSkillMountRecord = {
  vaultId: string
  mountedAt: number
}

export type BotSkillMountsFile = {
  version: 1
  mounts: Record<string, BotSkillMountRecord>
}

export function skillVaultDirectory(userDataPath: string = getProfileUserDataPath()): string {
  return join(userDataPath, SKILL_VAULT_DIRNAME)
}

export function botSkillMountsFilePath(botHome: string): string {
  return join(botHome, '.orca', BOT_SKILL_MOUNTS_FILENAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export async function readBotSkillMounts(botHome: string): Promise<BotSkillMountsFile> {
  const filePath = botSkillMountsFilePath(botHome)
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.mounts)) {
      return { version: 1, mounts: {} }
    }
    const mounts: Record<string, BotSkillMountRecord> = {}
    for (const [key, value] of Object.entries(parsed.mounts)) {
      if (!isValidVaultSkillId(key) || !isRecord(value)) {
        continue
      }
      if (typeof value.vaultId === 'string' && isValidVaultSkillId(value.vaultId)) {
        mounts[key] = {
          vaultId: value.vaultId,
          mountedAt: typeof value.mountedAt === 'number' ? value.mountedAt : 0
        }
      }
    }
    return { version: 1, mounts }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { version: 1, mounts: {} }
    }
    return { version: 1, mounts: {} }
  }
}

/**
 * Resolves mounted vault skill IDs with SQLite capability bundle authority taking strict
 * precedence. Once a bot has a SQLite capability bundle record (migrated), legacy
 * `<botHome>/.orca/bot-skill-mounts.json` fallback is disabled completely.
 */
export async function resolveBotAuthorizedVaultSkillIds(options: {
  botId?: string
  botHome: string
  activeBundle?: BotCapabilityBundle | null
  bundleRecord?: BotCapabilityBundleRecord | null
}): Promise<string[]> {
  const fromSql = resolveSqlAuthorizedCapabilityList(
    options,
    (bundle) => bundle.toolkit.vaultSkillIds
  )
  if (fromSql !== null) {
    return fromSql
  }
  const mounts = await readBotSkillMounts(options.botHome)
  return Object.values(mounts.mounts)
    .map((entry) => entry.vaultId)
    .sort((a, b) => a.localeCompare(b))
}

async function writeBotSkillMounts(botHome: string, file: BotSkillMountsFile): Promise<void> {
  const filePath = botSkillMountsFilePath(botHome)
  await mkdir(dirname(filePath), { recursive: true })
  const payload = `${JSON.stringify(file, null, 2)}\n`
  await writeFileDurable(durableWriteTempPath(filePath), filePath, payload)
}

/** Strictly rejects any symlink (file or directory) anywhere inside the canonical skill directory. */
export async function assertNoSymlinksWithinSkillDir(
  dirPath: string,
  canonicalSkillRoot: string,
  platform: NodeJS.Platform
): Promise<void> {
  const dirStat = await lstat(dirPath)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error('Vault skill directory must not be a symlink')
  }
  const canonicalDir = await realpath(dirPath)
  if (!isPathEqualOrUnder(canonicalDir, canonicalSkillRoot, platform)) {
    throw new Error('Vault skill path escapes its canonical skill directory')
  }
  const entries = await readdir(canonicalDir, { withFileTypes: true })
  for (const entry of entries) {
    const childPath = join(canonicalDir, entry.name)
    const stat = await lstat(childPath)
    if (stat.isSymbolicLink()) {
      throw new Error(`Vault skill contains disallowed symlink: ${entry.name}`)
    }
    const canonicalChild = await realpath(childPath)
    if (!isPathEqualOrUnder(canonicalChild, canonicalSkillRoot, platform)) {
      throw new Error(`Vault skill entry escapes its canonical skill directory: ${entry.name}`)
    }
    if (stat.isDirectory()) {
      await assertNoSymlinksWithinSkillDir(childPath, canonicalSkillRoot, platform)
    }
  }
}

export async function listVaultSkills(
  options: { userDataPath?: string; homeDir?: string; platform?: NodeJS.Platform } = {}
): Promise<{ vaultDir: string; skills: VaultSkillEntry[] }> {
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  const homeDir = options.homeDir ?? homedir()
  const platform = options.platform ?? process.platform
  const vaultDir = skillVaultDirectory(userDataPath)
  const displayVaultDir = collapseHomePath(vaultDir, homeDir)

  const vaultStat = await lstat(vaultDir).catch(() => null)
  if (!vaultStat || !vaultStat.isDirectory()) {
    return { vaultDir: displayVaultDir, skills: [] }
  }
  const canonicalVault = await realpath(vaultDir)
  const entries = await readdir(canonicalVault, { withFileTypes: true })
  const skills: VaultSkillEntry[] = []

  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidVaultSkillId(entry.name)) {
      continue
    }
    const skillDir = join(canonicalVault, entry.name)
    const skillFile = join(skillDir, 'SKILL.md')
    const fileStat = await lstat(skillFile).catch(() => null)
    if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) {
      continue
    }
    const canonicalSkillDir = await realpath(skillDir).catch(() => null)
    if (!canonicalSkillDir || !isPathEqualOrUnder(canonicalSkillDir, canonicalVault, platform)) {
      continue
    }
    const markdown = await readFile(skillFile, 'utf8').catch(() => null)
    if (markdown === null) {
      continue
    }
    const declared = declaredSkillMetadata(markdown)
    const summary = declared ?? summarizeSkillMarkdown(markdown)
    skills.push({
      id: entry.name,
      name: summary.name?.trim() || entry.name,
      description: summary.description?.trim() ?? '',
      displayPath: collapseHomePath(skillDir, homeDir)
    })
  }

  skills.sort((a, b) => a.id.localeCompare(b.id))
  return { vaultDir: displayVaultDir, skills }
}

export async function mountVaultSkillToBot(options: {
  botHome: string
  skillId: string
  agent?: string
  userDataPath?: string
  platform?: NodeJS.Platform
  now?: () => number
}): Promise<{ skillId: string; targetPath: string }> {
  const { botHome, skillId, agent } = options
  const platform = options.platform ?? process.platform
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  if (!isValidVaultSkillId(skillId)) {
    throw new Error(`Invalid skill ID: ${skillId}`)
  }

  const vaultDir = skillVaultDirectory(userDataPath)
  const vaultStat = await lstat(vaultDir).catch(() => null)
  if (!vaultStat || !vaultStat.isDirectory()) {
    throw new Error(`Skill "${skillId}" was not found in the skill vault.`)
  }
  const canonicalVault = await realpath(vaultDir)
  const sourceDir = resolve(canonicalVault, skillId)
  if (!isPathEqualOrUnder(sourceDir, canonicalVault, platform) || sourceDir === canonicalVault) {
    throw new Error(`Invalid skill ID: ${skillId}`)
  }
  const sourceStat = await lstat(sourceDir).catch(() => null)
  const skillFileStat = await lstat(join(sourceDir, 'SKILL.md')).catch(() => null)
  if (
    !sourceStat ||
    sourceStat.isSymbolicLink() ||
    !sourceStat.isDirectory() ||
    !skillFileStat?.isFile() ||
    skillFileStat.isSymbolicLink()
  ) {
    throw new Error(`Skill "${skillId}" was not found in the skill vault.`)
  }
  const canonicalSourceDir = await realpath(sourceDir)
  if (
    !isPathEqualOrUnder(canonicalSourceDir, canonicalVault, platform) ||
    canonicalSourceDir === canonicalVault
  ) {
    throw new Error(`Invalid skill ID: ${skillId}`)
  }
  await assertNoSymlinksWithinSkillDir(canonicalSourceDir, canonicalSourceDir, platform)

  const skillsDir = join(botHome, 'skills')
  await mkdir(skillsDir, { recursive: true })
  const canonicalSkillsDir = await realpath(skillsDir)
  const targetDir = resolve(canonicalSkillsDir, skillId)
  if (
    !isPathEqualOrUnder(targetDir, canonicalSkillsDir, platform) ||
    targetDir === canonicalSkillsDir
  ) {
    throw new Error(`Invalid target skill path for: ${skillId}`)
  }

  const mounts = await readBotSkillMounts(botHome)
  const existingTarget = await lstat(targetDir).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (existingTarget !== null && !Object.hasOwn(mounts.mounts, skillId)) {
    throw new Error(
      `Skill "${skillId}" already exists as a native private skill in this bot and was not mounted from the skill vault.`
    )
  }

  await rm(targetDir, { recursive: true, force: true })
  await cp(canonicalSourceDir, targetDir, { recursive: true })

  mounts.mounts[skillId] = {
    vaultId: skillId,
    mountedAt: (options.now ?? Date.now)()
  }
  await writeBotSkillMounts(botHome, mounts)

  await linkBotOwnSkills(botHome, { agent, platform })
  clearSkillDiscoveryCaches()
  return { skillId, targetPath: targetDir }
}

export async function unmountSkillFromBot(options: {
  botHome: string
  skillId: string
  agent?: string
  platform?: NodeJS.Platform
}): Promise<{ skillId: string; removed: boolean }> {
  const { botHome, skillId, agent } = options
  const platform = options.platform ?? process.platform
  if (!isValidVaultSkillId(skillId)) {
    throw new Error(`Invalid skill ID: ${skillId}`)
  }

  const mounts = await readBotSkillMounts(botHome)
  if (!Object.hasOwn(mounts.mounts, skillId)) {
    throw new Error(
      `Skill "${skillId}" was not mounted from the skill vault and cannot be unmounted here.`
    )
  }

  const skillsDir = join(botHome, 'skills')
  const skillsDirStat = await lstat(skillsDir).catch(() => null)
  if (!skillsDirStat?.isDirectory()) {
    delete mounts.mounts[skillId]
    await writeBotSkillMounts(botHome, mounts)
    return { skillId, removed: false }
  }
  const canonicalSkillsDir = await realpath(skillsDir)
  const targetDir = resolve(canonicalSkillsDir, skillId)
  if (
    !isPathEqualOrUnder(targetDir, canonicalSkillsDir, platform) ||
    targetDir === canonicalSkillsDir
  ) {
    throw new Error(`Invalid skill ID: ${skillId}`)
  }

  const targetStat = await lstat(targetDir).catch(() => null)
  if (!targetStat) {
    delete mounts.mounts[skillId]
    await writeBotSkillMounts(botHome, mounts)
    return { skillId, removed: false }
  }

  // Only remove the bot-side copy; never touch the vault source.
  await rm(targetDir, { recursive: true, force: true })

  delete mounts.mounts[skillId]
  await writeBotSkillMounts(botHome, mounts)

  await linkBotOwnSkills(botHome, { agent, platform })
  clearSkillDiscoveryCaches()
  return { skillId, removed: true }
}
