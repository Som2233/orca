import { open, readFile } from 'node:fs/promises'
import type {
  BotCapabilitySkillEntry,
  BotSkillCliHint
} from '#shared/bot-capabilities/bot-capabilities-types'
import { MAX_SKILL_PREVIEW_BYTES } from '#shared/bot-capabilities/bot-capabilities-types'
import {
  isPathEqualOrUnder,
  normalizePathForSkillDedup,
  parseSkillFrontmatterCliHints
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { probeCliPresencePhase1, type CliPresenceProbeDeps } from '../cli-tools/cli-tool-probe'
import type { DiscoveredSkill, SkillDiscoveryResult } from '#shared/skills/discovery/skills'
import {
  bundledSkillTextDigest,
  classifyBundledSkillPath
} from '../skills/bundled-skill-install/bundled-skill-classification'
import { nativeBundledSkillFilesystem } from '../skills/bundled-skill-install/bundled-skill-filesystem'
import {
  BUNDLED_SKILL_SOURCES,
  type BundledSkillSource
} from '../skills/bundled-skill-install/bundled-skill-sources'

/** Matches custom branch's PIPELINE_DISCOVERY_ROOT_ID without importing custom-only symbols. */
export const PIPELINE_DISCOVERY_ROOT_ID = 'home-orca-pipelines'

const CODEX_OFFICIAL_CACHED_PLUGIN_PATTERN = /(?:^|\/)\.codex\/plugins\/cache\/openai-[^/]+\//

/** Classifies Codex official cached plugin skills (openai-*) as Tier 2 runtime built-ins. */
export function isCodexOfficialCachedPluginSkill(
  skill: Pick<DiscoveredSkill, 'skillFilePath' | 'directoryPath' | 'rootPath' | 'rootPaths'>
): boolean {
  const candidates = [
    skill.skillFilePath,
    skill.directoryPath,
    skill.rootPath,
    ...(skill.rootPaths ?? [])
  ]
  return candidates.some((candidate) => {
    if (!candidate) {
      return false
    }
    const normalized = normalizePathForSkillDedup(candidate, 'win32')
    return (
      CODEX_OFFICIAL_CACHED_PLUGIN_PATTERN.test(normalized) ||
      CODEX_OFFICIAL_CACHED_PLUGIN_PATTERN.test(`${normalized}/`)
    )
  })
}

function findBundledCandidate(skill: DiscoveredSkill): BundledSkillSource | undefined {
  return BUNDLED_SKILL_SOURCES.find(
    (source) =>
      source.name === skill.name ||
      source.aliases?.includes(skill.name) ||
      (skill.bundledName !== undefined && source.name === skill.bundledName)
  )
}

/** Verifies Orca bundled identity by canonical name/alias AND SHA-256 digest (never name alone). */
export async function isVerifiedOrcaBundledSkill(skill: DiscoveredSkill): Promise<boolean> {
  const source = findBundledCandidate(skill)
  if (!source) {
    return false
  }
  const currentDigest = bundledSkillTextDigest(Buffer.from(source.text, 'utf8'))
  const classified = await classifyBundledSkillPath(
    nativeBundledSkillFilesystem,
    skill.directoryPath,
    source,
    currentDigest
  )
  if (classified.folderClass === 'current' || classified.folderClass === 'released') {
    return true
  }
  const raw = await readFile(skill.skillFilePath).catch(() => null)
  if (!raw) {
    return false
  }
  const digest = bundledSkillTextDigest(raw)
  return digest === currentDigest || source.releasedDigests.includes(digest)
}

export function isPipelineOnlySkill(
  skill: DiscoveredSkill,
  discovery: SkillDiscoveryResult,
  platform: NodeJS.Platform
): boolean {
  const pipelinePaths = discovery.sources
    .filter((source) => source.id === PIPELINE_DISCOVERY_ROOT_ID)
    .map((source) => normalizePathForSkillDedup(source.path, platform))
  if (pipelinePaths.length === 0) {
    return false
  }
  const roots = (skill.rootPaths?.length ? skill.rootPaths : [skill.rootPath]).map((root) =>
    normalizePathForSkillDedup(root, platform)
  )
  return (
    roots.length > 0 &&
    roots.every((root) => pipelinePaths.some((pipelineRoot) => root === pipelineRoot))
  )
}

export function isUnderExcludedBotPaths(
  skill: DiscoveredSkill,
  excludedRoots: readonly string[],
  platform: NodeJS.Platform
): boolean {
  const roots = skill.rootPaths?.length ? skill.rootPaths : [skill.rootPath]
  if (excludedRoots.some((root) => isPathEqualOrUnder(skill.directoryPath, root, platform))) {
    return true
  }
  return roots.some((rootPath) =>
    excludedRoots.some((excluded) => isPathEqualOrUnder(rootPath, excluded, platform))
  )
}

export async function readSkillPreviewFile(
  skillFilePath: string
): Promise<{ content: string; truncated: boolean }> {
  const handle = await open(skillFilePath, 'r')
  try {
    const fileStat = await handle.stat()
    const toRead = Math.min(fileStat.size, MAX_SKILL_PREVIEW_BYTES)
    const buffer = Buffer.alloc(toRead)
    const { bytesRead } = await handle.read(buffer, 0, toRead, 0)
    return {
      content: buffer.toString('utf8', 0, bytesRead),
      truncated: fileStat.size > MAX_SKILL_PREVIEW_BYTES
    }
  } finally {
    await handle.close()
  }
}

export async function probeSkillFrontmatterCliHints(
  content: string,
  probeCliDeps?: CliPresenceProbeDeps
): Promise<BotSkillCliHint[]> {
  const hintCommands = parseSkillFrontmatterCliHints(content)
  if (hintCommands.length === 0) {
    return []
  }
  const presence = await probeCliPresencePhase1(hintCommands, { deps: probeCliDeps })
  return hintCommands.map((command) => {
    const status = presence.get(command)
    return {
      command,
      present: status?.present ?? false,
      resolvedPath: status?.displayPath ?? null
    }
  })
}

export function classifyDiscoveredBotSkillEntry(
  discovered: DiscoveredSkill,
  normalizedId: string,
  displayPath: string,
  isOrcaBundled: boolean
): { bucket: 'builtins' | 'tier3'; entry: BotCapabilitySkillEntry } | null {
  const base = {
    name: discovered.name,
    description: discovered.description ?? '',
    displayPath,
    removable: false
  }
  if (isOrcaBundled) {
    return {
      bucket: 'builtins',
      entry: {
        ...base,
        id: `builtin:orca:${normalizedId}`,
        source: 'builtin',
        origin: 'orca-bundled',
        providerLabel: 'Orca'
      }
    }
  }
  if (discovered.sourceKind === 'bundled' || isCodexOfficialCachedPluginSkill(discovered)) {
    return {
      bucket: 'builtins',
      entry: {
        ...base,
        id: `builtin:runtime:${normalizedId}`,
        source: 'builtin',
        origin: 'runtime-bundled',
        providerLabel: discovered.sourceLabel
      }
    }
  }
  if (discovered.sourceKind === 'home' || discovered.sourceKind === 'plugin') {
    return {
      bucket: 'tier3',
      entry: {
        ...base,
        id: `passive:${normalizedId}`,
        source: 'global-passive',
        origin: discovered.sourceKind === 'plugin' ? 'plugin' : 'global',
        providerLabel: discovered.sourceLabel
      }
    }
  }
  return null
}
