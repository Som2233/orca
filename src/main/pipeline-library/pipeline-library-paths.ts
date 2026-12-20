import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertSafePipelineSlug } from '../../shared/pipeline-library/pipeline-slug'
import type { PipelineState } from '../../shared/pipeline-library/pipeline-library-types'

export const PIPELINE_SKILL_FILE_NAME = 'SKILL.md'
export const PIPELINE_DISCOVERY_ROOT_ID = 'home-orca-pipelines'
export const MAX_PIPELINE_SKILL_FILE_BYTES = 256 * 1024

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

export function isPathContainedInCanonicalRoot(
  canonicalRoot: string,
  canonicalCandidate: string,
  options: { allowEqual?: boolean; platform?: NodeJS.Platform } = {}
): boolean {
  const platform = options.platform ?? process.platform
  const normRoot = platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot
  const normCandidate = platform === 'win32' ? canonicalCandidate.toLowerCase() : canonicalCandidate
  const rel = relative(normRoot, normCandidate)
  if (rel === '') {
    return options.allowEqual === true
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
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
  const envRoot = process.env.ORCA_PIPELINE_LIBRARY_HOME?.trim()
  const activeDir = resolvePipelineLibraryRoots({ homeDir }).activeDir
  const path =
    joinPath === join
      ? activeDir
      : envRoot
        ? joinPath(envRoot, 'pipelines')
        : joinPath(homeDir, '.orca', 'pipelines')
  return {
    id: PIPELINE_DISCOVERY_ROOT_ID,
    label: 'Orca pipelines',
    path,
    sourceKind: 'home',
    providers: ['agent-skills'],
    owner: null
  }
}
