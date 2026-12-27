import { resolve } from 'node:path'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { mandateRank, type UniversalMandateTier } from '#shared/programs/standing-program-types'

export const MAX_REASSIGNMENTS = 2

export type ScopeAnchorBinding = {
  anchorType:
    | 'ops_ticket'
    | 'slack_thread'
    | 'feishu_thread'
    | 'telegram_topic'
    | 'bot_item'
    | 'linear_issue'
    | 'github_pr'
    | 'github_issue'
  anchorKey: string
  programId?: string | null
  scopeKey?: string | null
  ownerPrincipal: string
  allowedPrincipals: readonly string[]
  boundMandateTier: UniversalMandateTier
  targetBot: string
  targetChatId: string
}

export type InboundRouteRequest = {
  normalizedPrincipal: string
  verbatimText: string
  detectedSignals?: readonly string[]
}

export type L1AnchorGateResult =
  | {
      action: 'downgrade_external_context'
      trust: 'external'
      reason: 'sender_not_in_allowed_principals'
    }
  | {
      action: 'host_forced_handback'
      reason: 'heuristic_exceeds_bound_mandate'
      requiredTier: UniversalMandateTier
    }
  | {
      action: 'continue_worker_chat'
      targetBot: string
      chatId: string
      lockedMandateTier: UniversalMandateTier
    }

const M3_SIGNAL_PATTERN =
  /\b(delete|drop\s+table|rotate\s+password|change\s+password|payment|purchase|transfer|billing|publish\s+announcement|broadcast|force\s+push|revoke\s+access)\b/i
const M2_SIGNAL_PATTERN =
  /\b(update|edit|modify|create|commit|apply|sync|restart|patch|write|fix|refactor)\b/i

export function heuristicPrecheckMandate(
  verbatimText: string,
  detectedSignals: readonly string[] = []
): UniversalMandateTier {
  const signalSet = new Set(detectedSignals.map((item) => item.trim().toLowerCase()))
  if (
    signalSet.has('m3') ||
    signalSet.has('high_impact') ||
    signalSet.has('destructive') ||
    signalSet.has('payment') ||
    M3_SIGNAL_PATTERN.test(verbatimText)
  ) {
    return 'M3_HIGH_IMPACT_GATED'
  }
  if (
    signalSet.has('m2') ||
    signalSet.has('write') ||
    signalSet.has('mutation') ||
    M2_SIGNAL_PATTERN.test(verbatimText)
  ) {
    return 'M2_REVERSIBLE_ROUTINE'
  }
  return 'M1_READ_AND_REPORT'
}

/**
 * L1 immutable principal gate + non-escalating boundMandateTier lock.
 * Heuristic precheck only triggers safe handback; security boundaries are enforced by host gateways.
 */
export function evaluateL1AnchorGate(
  req: InboundRouteRequest,
  binding: ScopeAnchorBinding
): L1AnchorGateResult {
  const isAuthorized =
    req.normalizedPrincipal === binding.ownerPrincipal ||
    binding.allowedPrincipals.includes(req.normalizedPrincipal)
  if (!isAuthorized) {
    return {
      action: 'downgrade_external_context',
      trust: 'external',
      reason: 'sender_not_in_allowed_principals'
    }
  }
  const heuristicTier = heuristicPrecheckMandate(req.verbatimText, req.detectedSignals)
  if (mandateRank(heuristicTier) > mandateRank(binding.boundMandateTier)) {
    return {
      action: 'host_forced_handback',
      reason: 'heuristic_exceeds_bound_mandate',
      requiredTier: heuristicTier
    }
  }
  return {
    action: 'continue_worker_chat',
    targetBot: binding.targetBot,
    chatId: binding.targetChatId,
    lockedMandateTier: binding.boundMandateTier
  }
}

export type FourDimRouteRequest = {
  requiredMandateTier: UniversalMandateTier
  requiredReadPaths?: readonly string[]
  requiredWritePaths?: readonly string[]
  requiredWorktreeRepos?: readonly string[]
  requiredExclusiveResources?: readonly string[]
  requiredOrcaBrowserProfiles?: readonly string[]
  requiredCliCommands?: readonly string[]
  requiredMcpServers?: readonly string[]
  requiredVaultSkills?: readonly string[]
  signals?: readonly string[]
  summaryQuery?: string
  reassignmentCount?: number
  platform?: NodeJS.Platform
}

export type ScoredRouteCandidate = {
  botId: string
  bundle: BotCapabilityBundle
  score: number
  matchedAccepts: string[]
}

export type FourDimCapabilityRouteResult =
  | {
      action: 'escalate_circuit_breaker'
      reason: 'max_reassignments_reached'
      reassignmentCount: number
    }
  | {
      action: 'split_single_resource_subtasks'
      reason: 'multiple_exclusive_resources_require_split'
      subtasks: readonly {
        exclusiveResource: string
        request: FourDimRouteRequest
      }[]
    }
  | {
      action: 'direct_dispatch'
      candidate: ScoredRouteCandidate
    }
  | {
      action: 'closed_set_disambiguation'
      candidates: readonly ScoredRouteCandidate[]
    }
  | {
      action: 'escalate_no_candidate'
      reason: 'no_matching_capability_bundle'
    }

function coversPath(
  requiredPath: string,
  allowedRoots: readonly string[],
  platform: NodeJS.Platform
): boolean {
  const normalizedTarget = resolve(requiredPath)
  return allowedRoots.some((root) => isPathEqualOrUnder(normalizedTarget, resolve(root), platform))
}

function matchesStage1Bundle(
  req: FourDimRouteRequest,
  bundle: BotCapabilityBundle,
  platform: NodeJS.Platform
): boolean {
  // Zero Agent engine brand/tier filtering: every candidate uses its configured default Agent.
  if (mandateRank(req.requiredMandateTier) > mandateRank(bundle.policyAndProbes.maxMandateTier)) {
    return false
  }
  const readableRoots = [
    ...bundle.mountsAndLocks.readOnlyPaths,
    ...bundle.mountsAndLocks.writablePaths
  ]
  if (req.requiredReadPaths?.some((target) => !coversPath(target, readableRoots, platform))) {
    return false
  }
  if (
    req.requiredWritePaths?.some(
      (target) => !coversPath(target, bundle.mountsAndLocks.writablePaths, platform)
    )
  ) {
    return false
  }
  const repoSet = new Set(bundle.mountsAndLocks.worktreeRepos)
  if (req.requiredWorktreeRepos?.some((repo) => !repoSet.has(repo))) {
    return false
  }
  const resourceSet = new Set(bundle.mountsAndLocks.exclusiveResources)
  if (req.requiredExclusiveResources?.some((resource) => !resourceSet.has(resource))) {
    return false
  }
  if (req.requiredOrcaBrowserProfiles && req.requiredOrcaBrowserProfiles.length > 0) {
    const profileSet = new Set(bundle.mountsAndLocks.orcaBrowserProfiles ?? [])
    if (req.requiredOrcaBrowserProfiles.some((profile) => !profileSet.has(profile))) {
      return false
    }
  }
  if (req.requiredCliCommands && req.requiredCliCommands.length > 0) {
    if (bundle.toolkit.cliMode === 'none') {
      return false
    }
    const cliSet = new Set(bundle.toolkit.authorizedCliCommands)
    if (req.requiredCliCommands.some((cmd) => !cliSet.has(cmd))) {
      return false
    }
  }
  const mcpSet = new Set(bundle.toolkit.relayMcpServers)
  if (req.requiredMcpServers?.some((server) => !mcpSet.has(server))) {
    return false
  }
  const skillSet = new Set(bundle.toolkit.vaultSkillIds)
  if (req.requiredVaultSkills?.some((skill) => !skillSet.has(skill))) {
    return false
  }
  return true
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase()
}

function scoreStage2Candidate(
  req: FourDimRouteRequest,
  bundle: BotCapabilityBundle
): ScoredRouteCandidate | null {
  const signalTokens = (req.signals ?? []).map(normalizeToken).filter(Boolean)
  const excludeSet = new Set(bundle.routingCard.excludes.map(normalizeToken))
  if (signalTokens.some((signal) => excludeSet.has(signal))) {
    return null
  }
  const acceptSet = new Set(bundle.routingCard.accepts.map(normalizeToken))
  const matchedAccepts = signalTokens.filter((signal) => acceptSet.has(signal))
  let score = matchedAccepts.length * 10
  if (req.summaryQuery && bundle.routingCard.summary.trim()) {
    const summaryLower = bundle.routingCard.summary.toLowerCase()
    const queryWords = req.summaryQuery
      .toLowerCase()
      .split(/\W+/)
      .filter((word) => word.length >= 3)
    for (const word of new Set(queryWords)) {
      if (summaryLower.includes(word)) {
        score += 1
      }
    }
  }
  return { botId: bundle.botId, bundle, score, matchedAccepts }
}

/**
 * L4 deterministic 4D capability intersection + routingCard disambiguation.
 * Enforces MAX_REASSIGNMENTS=2 circuit breaker and single-resource subtask splitting.
 */
export function evaluateFourDimCapabilityRoute(
  req: FourDimRouteRequest,
  activeBundles: readonly BotCapabilityBundle[]
): FourDimCapabilityRouteResult {
  const reassignmentCount = req.reassignmentCount ?? 0
  if (reassignmentCount >= MAX_REASSIGNMENTS) {
    return {
      action: 'escalate_circuit_breaker',
      reason: 'max_reassignments_reached',
      reassignmentCount
    }
  }
  if (req.requiredExclusiveResources && req.requiredExclusiveResources.length > 1) {
    return {
      action: 'split_single_resource_subtasks',
      reason: 'multiple_exclusive_resources_require_split',
      subtasks: req.requiredExclusiveResources.map((exclusiveResource) => ({
        exclusiveResource,
        request: { ...req, requiredExclusiveResources: [exclusiveResource] }
      }))
    }
  }
  const platform = req.platform ?? process.platform
  const stage1 = activeBundles.filter((bundle) => matchesStage1Bundle(req, bundle, platform))
  const stage2 = stage1
    .map((bundle) => scoreStage2Candidate(req, bundle))
    .filter((candidate): candidate is ScoredRouteCandidate => candidate !== null)
    .sort((left, right) => right.score - left.score || left.botId.localeCompare(right.botId))

  if (stage2.length === 0) {
    return { action: 'escalate_no_candidate', reason: 'no_matching_capability_bundle' }
  }
  if (stage2.length === 1) {
    return { action: 'direct_dispatch', candidate: stage2[0]! }
  }
  return { action: 'closed_set_disambiguation', candidates: stage2 }
}
