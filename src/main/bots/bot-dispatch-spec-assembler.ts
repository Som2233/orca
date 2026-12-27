import type { ComposableProbeKind } from '#shared/bot-capabilities/bot-capabilities-types'
import type { UniversalMandateTier } from '#shared/programs/standing-program-types'
import type { TaskPrimarySurfaceKind } from '../runtime/orchestration/db/orchestration-records'

export type UniversalDispatchSpecInput = {
  executionSurfaceKind: TaskPrimarySurfaceKind
  executionSurfaceTarget: string
  scopeKey: string
  mandateTier: UniversalMandateTier
  verbatimRequest: string
  activeConstraints: readonly string[]
  scopeRedlines?: readonly string[]
  mountedResources?: {
    readOnlyPaths?: readonly string[]
    writablePaths?: readonly string[]
    worktreeRepos?: readonly string[]
    surfaceLockKey?: string | null
    stagedWritableDir?: string | null
  }
  verificationProbes?: readonly ComposableProbeKind[]
  recommendedWorkflows?: readonly string[]
  relatedWikiPointers?: readonly string[]
  programId?: string | null
}

function bulletLines(items: readonly string[] | undefined, emptyFallback: string): string {
  if (!items || items.length === 0) {
    return `- ${emptyFallback}`
  }
  return items.map((item) => `- ${item}`).join('\n')
}

/**
 * Deterministically builds a 5-section universal dispatch spec while preserving the owner or
 * trigger event text verbatim without rewriting or stripping characters.
 */
export function assembleUniversalDispatchSpec(input: UniversalDispatchSpecInput): string {
  const headerLines = [
    '# Orca Universal Task Dispatch Spec',
    `- Execution-Surface: \`${input.executionSurfaceKind}\` -> \`${input.executionSurfaceTarget}\` (scopeKey: \`${input.scopeKey}\`)`,
    `- Mandate-Tier: \`${input.mandateTier}\``,
    ...(input.programId ? [`- Program-Id: \`${input.programId}\``] : []),
    ...(input.mountedResources?.surfaceLockKey
      ? [`- Surface-Lock-Key: \`${input.mountedResources.surfaceLockKey}\``]
      : [])
  ]

  const mountLines: string[] = []
  if (input.mountedResources?.readOnlyPaths?.length) {
    mountLines.push(`Read-only paths: ${input.mountedResources.readOnlyPaths.join(', ')}`)
  }
  if (input.mountedResources?.writablePaths?.length) {
    mountLines.push(`Writable paths: ${input.mountedResources.writablePaths.join(', ')}`)
  }
  if (input.mountedResources?.stagedWritableDir) {
    mountLines.push(`Staged writable directory: ${input.mountedResources.stagedWritableDir}`)
  }
  if (input.mountedResources?.worktreeRepos?.length) {
    mountLines.push(`Worktree repos: ${input.mountedResources.worktreeRepos.join(', ')}`)
  }
  if (input.mountedResources?.surfaceLockKey) {
    mountLines.push(`Exclusive surface lock: ${input.mountedResources.surfaceLockKey}`)
  }
  if (input.verificationProbes?.length) {
    mountLines.push(`Active Step-1 probes: ${input.verificationProbes.join(', ')}`)
  }

  const pointerLines: string[] = [
    ...(input.recommendedWorkflows ?? []).map((workflow) => `Recommended workflow: ${workflow}`),
    ...(input.relatedWikiPointers ?? []).map((wiki) => `Related wiki: ${wiki}`)
  ]

  return [
    headerLines.join('\n'),
    `## 1. Verbatim Owner / Trigger Request (Immutable)\n${input.verbatimRequest}`,
    `## 2. Active Constraints & Mandate\n${bulletLines(input.activeConstraints, `Operate strictly within ${input.mandateTier}.`)}`,
    `## 3. Scope Redlines\n${bulletLines(input.scopeRedlines, 'No additional scope redlines declared.')}`,
    `## 4. Mounted Resources & Verification Probes\n${bulletLines(mountLines, 'Chat-only execution with default probes.')}`,
    `## 5. Relevant Memory & Workflow Pointers\n${bulletLines(pointerLines, 'No additional wiki or workflow pointers attached.')}`
  ].join('\n\n')
}
