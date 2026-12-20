import { basename } from 'node:path'
import type { DiscoveredSkill, SkillSourceKind } from '../../../shared/skills/discovery/skills'
import { bundledSkillNames } from '../../../shared/skills/bundled/bundled-skill-names'
import {
  isPipelineVisibleInContext,
  type PipelineDiscoveryContext,
  type PipelineScopePolicy
} from '../../pipeline-library/pipeline-scope-filter'
import type { SkillScanRoot } from './skill-discovery-sources'

export type ScannedSkill = DiscoveredSkill & {
  canonicalSkillFilePath: string
  pipelinePolicy?: PipelineScopePolicy
}

function mergeScannedSkill(
  seen: Map<string, DiscoveredSkill>,
  skill: ScannedSkill,
  rootProviders: readonly DiscoveredSkill['providers'][number][]
): void {
  const existing = seen.get(skill.canonicalSkillFilePath)
  if (!existing) {
    const { canonicalSkillFilePath, pipelinePolicy: _pipelinePolicy, ...publicSkill } = skill
    seen.set(canonicalSkillFilePath, {
      ...publicSkill,
      providers: [...new Set([...publicSkill.providers, ...rootProviders])],
      rootPaths: [skill.rootPath]
    })
    return
  }
  if (existing.rootPaths && !existing.rootPaths.includes(skill.rootPath)) {
    existing.rootPaths.push(skill.rootPath)
  }
  if (
    basename(skill.directoryPath) === skill.name &&
    bundledSkillNames(existing.name).slice(1).includes(basename(skill.directoryPath))
  ) {
    existing.directoryPath = skill.directoryPath
    existing.skillFilePath = skill.skillFilePath
  }
  const mergedProviders = [...existing.providers]
  for (const provider of [...skill.providers, ...rootProviders]) {
    if (!mergedProviders.includes(provider)) {
      mergedProviders.push(provider)
    }
  }
  existing.providers = mergedProviders
}

export function collectMergedDiscoveredSkills(args: {
  roots: readonly SkillScanRoot[]
  scans: readonly { value: { skills: ScannedSkill[] } }[]
  sourceKinds?: readonly SkillSourceKind[]
  expectedNames?: ReadonlySet<string>
  pipelineContext?: PipelineDiscoveryContext
}): DiscoveredSkill[] {
  const seen = new Map<string, DiscoveredSkill>()
  for (let index = 0; index < args.scans.length; index += 1) {
    const { value } = args.scans[index]
    const rootProviders = args.roots[index].providers
    for (const skill of value.skills) {
      if (
        skill.pipelinePolicy &&
        !isPipelineVisibleInContext(skill.pipelinePolicy, args.pipelineContext)
      ) {
        continue
      }
      if (args.sourceKinds?.length && !args.sourceKinds.includes(skill.sourceKind)) {
        continue
      }
      if (
        args.expectedNames &&
        !args.expectedNames.has(skill.name.trim().toLowerCase()) &&
        !args.expectedNames.has(basename(skill.directoryPath).trim().toLowerCase())
      ) {
        continue
      }
      mergeScannedSkill(seen, skill, rootProviders)
    }
  }
  return Array.from(seen.values())
}
