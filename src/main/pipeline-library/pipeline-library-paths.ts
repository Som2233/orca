import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertSafePipelineSlug } from '../../shared/pipeline-library/pipeline-slug'
import type { PipelineState } from '../../shared/pipeline-library/pipeline-library-types'

export const PIPELINE_SKILL_FILE_NAME = 'SKILL.md'

export type PipelineLibraryRootOptions = {
  homeDir?: string
  orcaRootDir?: string
  stagingDir?: string
  activeDir?: string
  disabledDir?: string
}

export type ResolvedPipelineLibraryRoots = {
  orcaRootDir: string
  stagingDir: string
  activeDir: string
  disabledDir: string
}

export function resolvePipelineLibraryRoots(
  options: PipelineLibraryRootOptions = {}
): ResolvedPipelineLibraryRoots {
  const envRoot = process.env.ORCA_PIPELINE_LIBRARY_HOME?.trim()
  const baseHome = options.homeDir ?? homedir()
  const orcaRootDir = resolve(options.orcaRootDir ?? (envRoot ? envRoot : join(baseHome, '.orca')))
  return {
    orcaRootDir,
    stagingDir: resolve(options.stagingDir ?? join(orcaRootDir, 'pipeline-staging')),
    activeDir: resolve(options.activeDir ?? join(orcaRootDir, 'pipelines')),
    disabledDir: resolve(options.disabledDir ?? join(orcaRootDir, 'pipeline-disabled'))
  }
}

export function rootForPipelineState(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState
): string {
  switch (state) {
    case 'staging':
      return roots.stagingDir
    case 'active':
      return roots.activeDir
    case 'disabled':
      return roots.disabledDir
  }
}

export function resolvePipelinePackageDir(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string
): string {
  const safeSlug = assertSafePipelineSlug(slug)
  const root = rootForPipelineState(roots, state)
  const candidate = resolve(root, safeSlug)
  const rel = relative(root, candidate)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Pipeline path escaped managed root for slug "${safeSlug}".`)
  }
  return candidate
}

export function resolvePipelineSkillFilePath(
  roots: ResolvedPipelineLibraryRoots,
  state: PipelineState,
  slug: string
): string {
  return join(resolvePipelinePackageDir(roots, state, slug), PIPELINE_SKILL_FILE_NAME)
}

export function activePipelineDiscoveryRoot(
  homeDir: string,
  joinPath: (...paths: string[]) => string = join
): {
  id: string
  label: string
  path: string
  sourceKind: 'home'
  providers: ['agent-skills']
  owner: null
} {
  return {
    id: 'home-orca-pipelines',
    label: 'Orca pipelines',
    path: joinPath(homeDir, '.orca', 'pipelines'),
    sourceKind: 'home',
    providers: ['agent-skills'],
    owner: null
  }
}
