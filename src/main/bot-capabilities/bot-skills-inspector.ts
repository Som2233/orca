import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import type {
  BotCapabilitiesSkillDetail,
  BotCapabilitiesSkillsResult,
  BotCapabilityBundle,
  BotCapabilityBundleRecord,
  BotCapabilitySkillEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  normalizePathForSkillDedup,
  resolveSkillSummary
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { isNativeChatSkillForAgent } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import type { Repo } from '#shared/repository/repo-types'
import { collapseHomePath } from '#shared/skills/bundled/bundled-skill-locations'
import type { SkillDiscoveryResult } from '#shared/skills/discovery/skills'
import { botOwnSkillsView } from '../bots/bot-own-skills'
import {
  botLinkedSkillsFolder,
  localSkillProjects,
  scanSkillProject
} from '../bots/bot-skill-projects'
import type { CliPresenceProbeDeps } from '../cli-tools/cli-tool-probe'
import { discoverSkillsOnTarget } from '../skills/discovery/skill-discovery-target'
import type { SkillProviderRootOverrides } from '../skills/providers/skill-provider-destinations'
import {
  classifyDiscoveredBotSkillEntry,
  isPipelineOnlySkill,
  isUnderExcludedBotPaths,
  isVerifiedOrcaBundledSkill,
  PIPELINE_DISCOVERY_ROOT_ID,
  probeSkillFrontmatterCliHints,
  readSkillPreviewFile
} from './bot-skill-classification'
import { readSkillSummaries } from './skill-summaries-store'
import { resolveBotAuthorizedVaultSkillIds } from './skill-vault-store'

export { PIPELINE_DISCOVERY_ROOT_ID }

export type ResolvedBotSkillRecord = {
  entry: BotCapabilitySkillEntry
  skillFilePath: string
}

export type InspectBotSkillsDeps = {
  homeDir?: string
  userDataPath?: string
  platform?: NodeJS.Platform
  linkedSkillsFolder?: string
  discoverSkills?: (options: {
    botHome: string
    linkedSkillsFolder?: string
    repos: readonly Repo[]
    providerRootOverrides?: SkillProviderRootOverrides
    refresh?: boolean
  }) => Promise<SkillDiscoveryResult>
  probeCliDeps?: CliPresenceProbeDeps
  activeBundle?: BotCapabilityBundle | null
  bundleRecord?: BotCapabilityBundleRecord | null
}

function withSkillSummary(
  entry: BotCapabilitySkillEntry,
  summaries: Readonly<Record<string, string>>
): BotCapabilitySkillEntry {
  const resolved = resolveSkillSummary(summaries, entry)
  return resolved.shortDescription ? { ...entry, ...resolved } : entry
}

export async function inspectBotSkillsResolved(options: {
  bot: Pick<Bot, 'id' | 'agent' | 'skillProjects'>
  botHome: string
  repos: readonly Repo[]
  providerRootOverrides?: SkillProviderRootOverrides
  refresh?: boolean
  deps?: InspectBotSkillsDeps
}): Promise<{ skills: ResolvedBotSkillRecord[]; builtins: ResolvedBotSkillRecord[] }> {
  const deps = options.deps ?? {}
  const homeDir = deps.homeDir ?? homedir()
  const platform = deps.platform ?? process.platform
  const linkedSkillsFolder = deps.linkedSkillsFolder ?? botLinkedSkillsFolder(options.bot.id)

  const [ownView, scannedLinkedProjects, authorizedVaultSkillIds, summariesFile, discovery] =
    await Promise.all([
      botOwnSkillsView(options.botHome, platform),
      Promise.all(
        localSkillProjects(options.bot.skillProjects ?? [], options.repos).map(async (repo) => ({
          repo,
          scanned: await scanSkillProject(repo.path)
        }))
      ),
      resolveBotAuthorizedVaultSkillIds({
        botId: options.bot.id,
        botHome: options.botHome,
        activeBundle: deps.activeBundle,
        bundleRecord: deps.bundleRecord
      }),
      readSkillSummaries(deps.userDataPath),
      deps.discoverSkills
        ? deps.discoverSkills({
            botHome: options.botHome,
            linkedSkillsFolder,
            repos: options.repos,
            providerRootOverrides: options.providerRootOverrides,
            refresh: options.refresh
          })
        : discoverSkillsOnTarget(
            { kind: 'native-host', cwd: options.botHome, linkedSkillsFolder },
            [...options.repos],
            {
              providerRootOverrides: options.providerRootOverrides,
              refresh: options.refresh === true
            }
          )
    ])
  const mountedVaultSkillSet = new Set(authorizedVaultSkillIds)
  const tier4: ResolvedBotSkillRecord[] = []
  const excludedRoots: string[] = [
    join(options.botHome, 'skills'),
    join(options.botHome, '.agents', 'skills'),
    join(options.botHome, '.claude', 'skills'),
    linkedSkillsFolder
  ]
  for (const own of ownView.skills) {
    const folderName = basename(own.folder)
    const mountedFromVault = mountedVaultSkillSet.has(folderName)
    excludedRoots.push(own.folder)
    tier4.push({
      skillFilePath: join(own.folder, 'SKILL.md'),
      entry: {
        id: `own:${folderName}`,
        name: own.name,
        description: own.description ?? '',
        source: 'bot-mounted',
        origin: 'bot-own',
        displayPath: collapseHomePath(own.folder, homeDir),
        folderName,
        removable: mountedFromVault,
        mountedFromVault
      }
    })
  }
  for (const agentOnly of ownView.agentOnly) {
    const folderName = basename(agentOnly.folder)
    excludedRoots.push(agentOnly.folder)
    tier4.push({
      skillFilePath: join(agentOnly.folder, 'SKILL.md'),
      entry: {
        id: `agent-only:${normalizePathForSkillDedup(agentOnly.folder, platform)}`,
        name: agentOnly.name,
        description: agentOnly.description ?? '',
        source: 'bot-mounted',
        origin: 'bot-agent-only',
        displayPath: collapseHomePath(agentOnly.folder, homeDir),
        folderName,
        removable: false
      }
    })
  }
  for (const { repo, scanned } of scannedLinkedProjects) {
    if (!scanned) {
      continue
    }
    excludedRoots.push(scanned.skillsDir)
    for (const skill of scanned.skills) {
      excludedRoots.push(skill.folder)
      tier4.push({
        skillFilePath: skill.skillFile,
        entry: {
          id: `linked:${repo.id}:${normalizePathForSkillDedup(skill.folder, platform)}`,
          name: skill.name,
          description: skill.description ?? '',
          source: 'bot-mounted',
          origin: 'linked-project',
          displayPath: collapseHomePath(skill.folder, homeDir),
          removable: false,
          providerLabel: repo.displayName
        }
      })
    }
  }
  const tier3: ResolvedBotSkillRecord[] = []
  const builtins: ResolvedBotSkillRecord[] = []
  for (const discovered of discovery.skills) {
    if (
      isPipelineOnlySkill(discovered, discovery, platform) ||
      isUnderExcludedBotPaths(discovered, excludedRoots, platform) ||
      !isNativeChatSkillForAgent(options.bot.agent, discovered, discovery)
    ) {
      continue
    }
    const normalizedId = normalizePathForSkillDedup(discovered.directoryPath, platform)
    const displayPath = collapseHomePath(discovered.directoryPath, homeDir)
    const classified = classifyDiscoveredBotSkillEntry(
      discovered,
      normalizedId,
      displayPath,
      await isVerifiedOrcaBundledSkill(discovered)
    )
    if (classified?.bucket === 'builtins') {
      builtins.push({ skillFilePath: discovered.skillFilePath, entry: classified.entry })
    } else if (classified?.bucket === 'tier3') {
      tier3.push({ skillFilePath: discovered.skillFilePath, entry: classified.entry })
    }
  }

  const summaries = summariesFile.summaries
  for (const list of [tier4, tier3, builtins]) {
    for (const record of list) {
      record.entry = withSkillSummary(record.entry, summaries)
    }
  }

  tier4.sort((a, b) => a.entry.name.localeCompare(b.entry.name))
  tier3.sort((a, b) => a.entry.name.localeCompare(b.entry.name))
  builtins.sort((a, b) => a.entry.name.localeCompare(b.entry.name))

  return { skills: [...tier4, ...tier3], builtins }
}

export async function inspectBotSkills(options: {
  bot: Pick<Bot, 'id' | 'agent' | 'skillProjects'>
  botHome: string
  repos: readonly Repo[]
  providerRootOverrides?: SkillProviderRootOverrides
  includeBuiltins?: boolean
  refresh?: boolean
  deps?: InspectBotSkillsDeps
}): Promise<BotCapabilitiesSkillsResult> {
  const { skills, builtins } = await inspectBotSkillsResolved(options)
  return {
    skills: skills.map((record) => record.entry),
    builtins: options.includeBuiltins ? builtins.map((record) => record.entry) : [],
    builtinCount: builtins.length
  }
}

export async function readBotSkillDetail(options: {
  bot: Pick<Bot, 'id' | 'agent' | 'skillProjects'>
  botHome: string
  repos: readonly Repo[]
  skillId: string
  providerRootOverrides?: SkillProviderRootOverrides
  deps?: InspectBotSkillsDeps
}): Promise<BotCapabilitiesSkillDetail> {
  const { skills, builtins } = await inspectBotSkillsResolved(options)
  const record = [...skills, ...builtins].find((item) => item.entry.id === options.skillId)
  if (!record) {
    throw new Error(`Skill not found: ${options.skillId}`)
  }
  const preview = await readSkillPreviewFile(record.skillFilePath).catch(() => ({
    content: '',
    truncated: false
  }))
  const cliHints = await probeSkillFrontmatterCliHints(preview.content, options.deps?.probeCliDeps)
  return {
    id: record.entry.id,
    name: record.entry.name,
    description: record.entry.description,
    ...(record.entry.shortDescription ? { shortDescription: record.entry.shortDescription } : {}),
    ...(record.entry.matchedSummaryKey
      ? { matchedSummaryKey: record.entry.matchedSummaryKey }
      : {}),
    displayPath: record.entry.displayPath,
    content: preview.content,
    truncated: preview.truncated,
    cliHints
  }
}
