import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type {
  BotCapabilitiesSkillDetail,
  BotCapabilitiesSkillsResult,
  BotCapabilitySkillEntry,
  BotSkillCliHint
} from '../../shared/bot-capabilities/bot-capabilities-types'
import {
  normalizePathForSkillDedup,
  parseSkillFrontmatterCliHints,
  resolveSkillSummary
} from '../../shared/bot-capabilities/bot-capabilities-sanitizers'
import { isNativeChatSkillForAgent } from '../../shared/native-chat/input/commands/native-chat-skill-visibility'
import type { Repo } from '../../shared/repository/repo-types'
import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
import type { SkillDiscoveryResult } from '../../shared/skills/discovery/skills'
import { botOwnSkillsView } from '../bots/bot-own-skills'
import {
  botLinkedSkillsFolder,
  localSkillProjects,
  scanSkillProject
} from '../bots/bot-skill-projects'
import { probeCliPresencePhase1, type CliPresenceProbeDeps } from '../cli-tools/cli-tool-probe'
import { discoverSkillsOnTarget } from '../skills/discovery/skill-discovery-target'
import type { SkillProviderRootOverrides } from '../skills/providers/skill-provider-destinations'
import {
  isCodexOfficialCachedPluginSkill,
  isPipelineOnlySkill,
  isUnderExcludedBotPaths,
  isVerifiedOrcaBundledSkill,
  PIPELINE_DISCOVERY_ROOT_ID,
  readSkillPreviewFile
} from './bot-skill-classification'
import { readSkillSummaries } from './skill-summaries-store'
import { readBotSkillMounts } from './skill-vault-store'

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

  const [ownView, scannedLinkedProjects, mountsFile, summariesFile, discovery] = await Promise.all([
    botOwnSkillsView(options.botHome, platform),
    Promise.all(
      localSkillProjects(options.bot.skillProjects ?? [], options.repos).map(async (repo) => ({
        repo,
        scanned: await scanSkillProject(repo.path)
      }))
    ),
    readBotSkillMounts(options.botHome),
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

  const tier4: ResolvedBotSkillRecord[] = []
  const excludedRoots: string[] = [
    join(options.botHome, 'skills'),
    join(options.botHome, '.agents', 'skills'),
    join(options.botHome, '.claude', 'skills'),
    linkedSkillsFolder
  ]

  for (const own of ownView.skills) {
    const folderName = basename(own.folder)
    const mountedFromVault = Object.hasOwn(mountsFile.mounts, folderName)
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

    if (await isVerifiedOrcaBundledSkill(discovered)) {
      builtins.push({
        skillFilePath: discovered.skillFilePath,
        entry: {
          id: `builtin:orca:${normalizedId}`,
          name: discovered.name,
          description: discovered.description ?? '',
          source: 'builtin',
          origin: 'orca-bundled',
          displayPath,
          removable: false,
          providerLabel: 'Orca'
        }
      })
      continue
    }

    if (discovered.sourceKind === 'bundled' || isCodexOfficialCachedPluginSkill(discovered)) {
      builtins.push({
        skillFilePath: discovered.skillFilePath,
        entry: {
          id: `builtin:runtime:${normalizedId}`,
          name: discovered.name,
          description: discovered.description ?? '',
          source: 'builtin',
          origin: 'runtime-bundled',
          displayPath,
          removable: false,
          providerLabel: discovered.sourceLabel
        }
      })
      continue
    }

    if (discovered.sourceKind === 'home' || discovered.sourceKind === 'plugin') {
      tier3.push({
        skillFilePath: discovered.skillFilePath,
        entry: {
          id: `passive:${normalizedId}`,
          name: discovered.name,
          description: discovered.description ?? '',
          source: 'global-passive',
          origin: discovered.sourceKind === 'plugin' ? 'plugin' : 'global',
          displayPath,
          removable: false,
          providerLabel: discovered.sourceLabel
        }
      })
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
  const hintCommands = parseSkillFrontmatterCliHints(preview.content)
  let cliHints: BotSkillCliHint[] = []
  if (hintCommands.length > 0) {
    // Presence-only Phase 1 check; SKILL.md frontmatter hints are never executed.
    const presence = await probeCliPresencePhase1(hintCommands, {
      deps: options.deps?.probeCliDeps
    })
    cliHints = hintCommands.map((command) => {
      const status = presence.get(command)
      return {
        command,
        present: status?.present ?? false,
        resolvedPath: status?.displayPath ?? null
      }
    })
  }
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
