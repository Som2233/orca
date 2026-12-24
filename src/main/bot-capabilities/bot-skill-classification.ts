import { open, readFile } from 'node:fs/promises'
import { MAX_SKILL_PREVIEW_BYTES } from '../../shared/bot-capabilities/bot-capabilities-types'
import {
  isPathEqualOrUnder,
  normalizePathForSkillDedup
} from '../../shared/bot-capabilities/bot-capabilities-sanitizers'
import type { DiscoveredSkill, SkillDiscoveryResult } from '../../shared/skills/discovery/skills'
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
