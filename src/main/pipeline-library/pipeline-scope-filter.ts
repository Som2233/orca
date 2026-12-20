import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import { getNativeChatAgentProfile } from '../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { parsePipelineSkillMarkdown } from '../../shared/pipeline-library/pipeline-frontmatter'
import type { PipelineScope } from '../../shared/pipeline-library/pipeline-library-types'
import type { SkillProvider } from '../../shared/skills/discovery/skills'
import {
  activePipelineDiscoveryRoot,
  isPathContainedInCanonicalRoot,
  MAX_PIPELINE_SKILL_FILE_BYTES
} from './pipeline-library-paths'

export type PipelineScopePolicy = {
  scope: PipelineScope
  targetBots: readonly string[]
  targetProjects: readonly string[]
}

export type PipelineDiscoveryContext = {
  botId?: string | null
  primaryBotId?: string | null
  isPrimaryBot?: boolean
  projectId?: string | null
  projectIds?: readonly string[]
  agent?: AgentType | null
  /** Explicit opt-in for host-wide inventory queries without a session context. */
  includeAllScopes?: boolean
}

export function isPipelineVisibleInContext(
  policy: PipelineScopePolicy,
  context?: PipelineDiscoveryContext | null
): boolean {
  if (context?.includeAllScopes === true) {
    return true
  }
  switch (policy.scope) {
    case 'global':
      return true
    case 'primary-bot': {
      if (context?.isPrimaryBot === true) {
        return true
      }
      if (context?.isPrimaryBot === false) {
        return false
      }
      const botId = context?.botId?.trim()
      const primaryBotId = context?.primaryBotId?.trim()
      return Boolean(botId && primaryBotId && botId === primaryBotId)
    }
    case 'specific-bots': {
      const botId = context?.botId?.trim()
      if (!botId) {
        return false
      }
      return policy.targetBots.some((candidate) => candidate.trim() === botId)
    }
    case 'project': {
      const candidates = new Set<string>()
      const primaryProject = context?.projectId?.trim()
      if (primaryProject) {
        candidates.add(primaryProject)
      }
      for (const projectId of context?.projectIds ?? []) {
        const trimmed = projectId.trim()
        if (trimmed) {
          candidates.add(trimmed)
        }
      }
      if (candidates.size === 0) {
        return false
      }
      return policy.targetProjects.some((target) => candidates.has(target.trim()))
    }
  }
}

export function pipelineDiscoveryContextKey(context?: PipelineDiscoveryContext | null): string {
  if (!context) {
    return 'none'
  }
  const projectIds = [...new Set((context.projectIds ?? []).map((id) => id.trim()).filter(Boolean))]
    .sort()
    .join(',')
  return JSON.stringify([
    context.botId?.trim() ?? null,
    context.primaryBotId?.trim() ?? null,
    context.isPrimaryBot ?? null,
    context.projectId?.trim() ?? null,
    projectIds,
    context.agent ?? null,
    context.includeAllScopes === true
  ])
}

/** Reads scope policy from an active pipeline SKILL.md with symlink and size-cap guards. */
export async function readPipelineScopePolicy(
  skillFilePath: string
): Promise<PipelineScopePolicy | null> {
  try {
    const dirPath = dirname(skillFilePath)
    const dirStats = await lstat(dirPath)
    if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
      return null
    }
    const fileStats = await lstat(skillFilePath)
    if (
      fileStats.isSymbolicLink() ||
      !fileStats.isFile() ||
      fileStats.size > MAX_PIPELINE_SKILL_FILE_BYTES
    ) {
      return null
    }
    const [canonicalDir, canonicalFile] = await Promise.all([
      realpath(dirPath),
      realpath(skillFilePath)
    ])
    if (!isPathContainedInCanonicalRoot(canonicalDir, canonicalFile, { allowEqual: false })) {
      return null
    }
    const raw = await readFile(canonicalFile, 'utf8')
    const doc = parsePipelineSkillMarkdown(raw, basename(dirPath))
    return {
      scope: doc.scope,
      targetBots: doc.targetBots,
      targetProjects: doc.targetProjects
    }
  } catch {
    return null
  }
}

export function buildPipelineDiscoveryScanRoot(
  homeDir: string,
  joinPath: ((...paths: string[]) => string) | undefined,
  pipelineContext?: PipelineDiscoveryContext
): {
  id: string
  label: string
  path: string
  sourceKind: 'home'
  providers: SkillProvider[]
  owner: AgentType | null
} {
  const base = activePipelineDiscoveryRoot(homeDir, joinPath)
  const profile = pipelineContext?.agent ? getNativeChatAgentProfile(pipelineContext.agent) : null
  if (profile?.skipsSharedSkillFolders === true) {
    return {
      ...base,
      owner: profile.skillSourceOwner,
      providers:
        profile.skillSourceOwner === 'claude' ? ['claude', 'agent-skills'] : ['agent-skills']
    }
  }
  return base
}
