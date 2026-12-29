import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { BotCapabilityBundleStore } from '../bot-capabilities/bot-capability-bundle-store'
import type { MountPathValidationOptions } from '../bot-capabilities/mount-path-policy'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { assembleUniversalDispatchSpec } from './bot-dispatch-spec-assembler'
import {
  evaluateFourDimCapabilityRoute,
  evaluateL1AnchorGate,
  heuristicPrecheckMandate,
  type ScopeAnchorBinding
} from './bot-four-layer-router'
import {
  findActiveAnchorBinding,
  inferPrimarySurfaceKind,
  parseStagedWritableDirs,
  parseWritablePathsFromLease,
  type StagedWritableMountRef
} from './cross-bot-dispatch-surface-records'
import {
  deleteUncommittedWatchdogLease,
  ExecutionSurfaceProvisioner,
  getWatchdogLease,
  resolveLeaseIfActive,
  type WatchdogLeaseRecord
} from './execution-surface-provisioner'
import {
  armRuntimeWatchdogLease,
  cancelRuntimeWatchdogLease
} from '../runtime/orchestration/workers/turn-stops/harness-rpc-activity-registry'
import { getLatestCallerTokenBindingForSession } from '../runtime/rpc/dispatch/caller-session-token-registry'
import { registerAskWatchdogLease } from '../runtime/rpc/methods/bots-asks'
import { StandingProgramStore } from './standing-program-store'

export {
  resolveTurnSenderPrincipal,
  type StagedWritableMountRef
} from './cross-bot-dispatch-surface-records'

export type PreparedCrossBotDispatchSurface = {
  body: string
  stagedWritableDirs: readonly StagedWritableMountRef[]
  acquireLease: (targetChatId: string) => WatchdogLeaseRecord
  releaseUncommittedLease: () => void
  abortStaging: () => Promise<void>
}

export function isFourDimCapabilityRouterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.ORCA_4D_CAPABILITY_ROUTER?.trim().toLowerCase()
  return flag === '1' || flag === 'true'
}

/**
 * Prepares execution surface staging, evaluates L1/L4 capability routing and spec assembly
 * when `ORCA_4D_CAPABILITY_ROUTER` is enabled, and returns fenced lease lifecycle callbacks
 * for live cross-bot dispatch admission.
 */
export async function prepareCrossBotDispatchSurface(input: {
  db: OrchestrationDb
  askId: string
  dispatchId?: string | null
  targetBotId: string
  senderPrincipal?: string | null
  anchorKey?: string | null
  body: string
  taintedExternal?: boolean
  env?: NodeJS.ProcessEnv
  pathOptions?: MountPathValidationOptions
}): Promise<PreparedCrossBotDispatchSurface> {
  const bundleStore = new BotCapabilityBundleStore(input.db, input.pathOptions)
  const provisioner = new ExecutionSurfaceProvisioner(input.db, input.pathOptions)
  const targetBundle = bundleStore.getActiveBundle(input.targetBotId)
  const routerEnabled = isFourDimCapabilityRouterEnabled(input.env)
  const requiredMandateTier = heuristicPrecheckMandate(input.body)
  const anchorBinding: ScopeAnchorBinding | null = findActiveAnchorBinding(
    input.db,
    input.anchorKey
  )
  const manifestSlaOverrideMs = anchorBinding?.programId
    ? (new StandingProgramStore(input.db).getProgram(anchorBinding.programId)?.manifest
        .slaOverrideMs ?? null)
    : null

  if (routerEnabled) {
    if (anchorBinding && input.senderPrincipal) {
      const l1 = evaluateL1AnchorGate(
        { normalizedPrincipal: input.senderPrincipal, verbatimText: input.body },
        anchorBinding
      )
      if (l1.action === 'host_forced_handback') {
        throw new OrchestrationError(
          'l1_anchor_mandate_exceeded',
          `Request requires ${l1.requiredTier} which exceeds bound mandate ${anchorBinding.boundMandateTier}; hand back to coordinator.`
        )
      }
    }
    const activeBundles = bundleStore.listActiveBundles()
    if (activeBundles.length > 0 && targetBundle) {
      const route = evaluateFourDimCapabilityRoute(
        {
          requiredMandateTier,
          requiredReadPaths: targetBundle.mountsAndLocks.readOnlyPaths,
          requiredWritePaths: targetBundle.mountsAndLocks.writablePaths,
          requiredWorktreeRepos: targetBundle.mountsAndLocks.worktreeRepos,
          requiredExclusiveResources: targetBundle.mountsAndLocks.exclusiveResources,
          summaryQuery: input.body
        },
        activeBundles
      )
      if (route.action === 'escalate_circuit_breaker') {
        throw new OrchestrationError(
          'max_reassignments_reached',
          'Cross-bot route circuit breaker tripped (MAX_REASSIGNMENTS reached).'
        )
      }
      if (route.action === 'split_single_resource_subtasks') {
        throw new OrchestrationError(
          'multiple_exclusive_resources',
          'Dispatch targets multiple exclusive resources and must be split into single-resource subtasks.'
        )
      }
    }
  }

  const stagedWritableDirs: StagedWritableMountRef[] = []
  const abortStaging = async (): Promise<void> => {
    for (const staged of stagedWritableDirs.toReversed()) {
      await provisioner.abortStaging(staged.writablePath, staged.dispatchId).catch(() => {})
    }
  }

  try {
    for (const writablePath of targetBundle?.mountsAndLocks.writablePaths ?? []) {
      const prepared = await provisioner.prepareStaging(writablePath, input.askId)
      stagedWritableDirs.push({
        writablePath: prepared.canonicalWritablePath,
        stagingDir: prepared.stagingDir,
        dispatchId: input.askId
      })
    }
  } catch (error) {
    await abortStaging()
    throw error
  }

  const primarySurfaceKind = inferPrimarySurfaceKind(targetBundle)
  const surfaceLockKey = targetBundle?.mountsAndLocks.exclusiveResources[0] ?? null
  const effectiveBody = routerEnabled
    ? assembleUniversalDispatchSpec({
        executionSurfaceKind: primarySurfaceKind,
        executionSurfaceTarget:
          surfaceLockKey ??
          stagedWritableDirs[0]?.writablePath ??
          targetBundle?.mountsAndLocks.worktreeRepos[0] ??
          `bot:${input.targetBotId}`,
        scopeKey: anchorBinding?.scopeKey ?? `bot-${input.targetBotId}`,
        mandateTier: targetBundle?.policyAndProbes.maxMandateTier ?? requiredMandateTier,
        verbatimRequest: input.body,
        activeConstraints: [
          `Stay within ${targetBundle?.policyAndProbes.maxMandateTier ?? requiredMandateTier}.`
        ],
        mountedResources: {
          readOnlyPaths: targetBundle?.mountsAndLocks.readOnlyPaths,
          writablePaths: targetBundle?.mountsAndLocks.writablePaths,
          worktreeRepos: targetBundle?.mountsAndLocks.worktreeRepos,
          surfaceLockKey,
          stagedWritableDir: stagedWritableDirs[0]?.stagingDir ?? null
        },
        verificationProbes: targetBundle?.policyAndProbes.verificationProbes,
        programId: anchorBinding?.programId ?? null
      })
    : input.body

  let leaseAcquired = false
  return {
    body: effectiveBody,
    stagedWritableDirs,
    acquireLease: (targetChatId: string) => {
      const bareSessionId = targetChatId.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
        ? targetChatId.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
        : targetChatId
      const tokenBinding = bareSessionId
        ? getLatestCallerTokenBindingForSession(bareSessionId)
        : null
      const lease = registerAskWatchdogLease(input.db, {
        askId: input.askId,
        dispatchId: input.dispatchId ?? null,
        targetBot: input.targetBotId,
        targetChatId,
        orcaSessionId: bareSessionId || null,
        boundProcessIncarnation: tokenBinding?.processIncarnation ?? null,
        // A newly admitted ask has not started its own turn yet and may queue behind an
        // in-flight turn on an existing delegated chat, so never pin it to an earlier turn id.
        boundTurnId: null,
        primarySurfaceKind,
        mountedResources: {
          readOnlyPaths: targetBundle?.mountsAndLocks.readOnlyPaths ?? [],
          writablePaths: targetBundle?.mountsAndLocks.writablePaths ?? [],
          worktreeRepos: targetBundle?.mountsAndLocks.worktreeRepos ?? [],
          stagedWritableDirs
        },
        exclusiveResources: targetBundle?.mountsAndLocks.exclusiveResources,
        taintedExternal: input.taintedExternal === true,
        slaTier: targetBundle?.routingCard.slaTier ?? 'routine_ops',
        manifestSlaOverrideMs,
        bundleSlaOverrideMs: targetBundle?.routingCard.slaOverrideMs
      })
      armRuntimeWatchdogLease(input.db, lease)
      leaseAcquired = true
      return lease
    },
    releaseUncommittedLease: () => {
      if (leaseAcquired) {
        deleteUncommittedWatchdogLease(input.db, input.askId)
        leaseAcquired = false
      }
    },
    abortStaging
  }
}

/** Commits any staged writable directories recorded on a cross-bot dispatch lease before reply commit. */
export async function commitCrossBotDispatchStagingOnReply(
  db: OrchestrationDb,
  askId: string,
  pathOptions?: MountPathValidationOptions
): Promise<{ hasLease: boolean; committedFiles: string[] }> {
  const lease = getWatchdogLease(db, askId)
  if (!lease) {
    return { hasLease: false, committedFiles: [] }
  }
  const stagedDirs = parseStagedWritableDirs(lease.mountedResourcesJson)
  if (stagedDirs.length === 0) {
    return { hasLease: true, committedFiles: [] }
  }
  const provisioner = new ExecutionSurfaceProvisioner(db, pathOptions)
  const committedFiles: string[] = []
  for (const entry of stagedDirs) {
    const result = await provisioner.commitStaging(entry.writablePath, entry.dispatchId)
    committedFiles.push(...result.committedFiles)
  }
  return { hasLease: true, committedFiles }
}

/** Resolves an active or nudged cross-bot watchdog lease once the reply message commits. */
export function resolveCrossBotDispatchLeaseOnReply(
  db: OrchestrationDb,
  askId: string,
  now = Date.now()
): WatchdogLeaseRecord | null {
  const lease = getWatchdogLease(db, askId)
  if (!lease || (lease.state !== 'active' && lease.state !== 'nudged')) {
    return null
  }
  cancelRuntimeWatchdogLease(db, askId)
  return resolveLeaseIfActive(db, askId, now)
}

async function abortCrossBotDispatchStaging(
  db: OrchestrationDb,
  lease: WatchdogLeaseRecord,
  pathOptions?: MountPathValidationOptions
): Promise<void> {
  const provisioner = new ExecutionSurfaceProvisioner(db, pathOptions)
  const seen = new Set<string>()
  const targets: { writablePath: string; dispatchId: string }[] = [
    ...parseStagedWritableDirs(lease.mountedResourcesJson).map(({ writablePath, dispatchId }) => ({
      writablePath,
      dispatchId
    })),
    ...(lease.dispatchId
      ? parseWritablePathsFromLease(lease.mountedResourcesJson).map((writablePath) => ({
          writablePath,
          dispatchId: lease.dispatchId!
        }))
      : [])
  ]
  for (const target of targets) {
    const key = `${target.writablePath}\0${target.dispatchId}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    await provisioner.abortStaging(target.writablePath, target.dispatchId).catch(() => undefined)
  }
}

/**
 * Releases an active/nudged cross-bot watchdog lease when a request settles outside
 * `orchestration.reply` (handoff completion, external post, unanswered end, or unread drop):
 * cancels any SLA timer, resolves the lease atomically (handing over queued same-session locks),
 * and cleans up uncommitted `.orca-staging/<askId>` directories. Safe and idempotent.
 */
export async function releaseCrossBotDispatchLeaseOnSettlement(
  db: OrchestrationDb,
  askId: string,
  options?: { pathOptions?: MountPathValidationOptions; now?: number }
): Promise<{ released: boolean; lease: WatchdogLeaseRecord | null; timerCancelled: boolean }> {
  const existing = getWatchdogLease(db, askId)
  if (!existing || (existing.state !== 'active' && existing.state !== 'nudged')) {
    return { released: false, lease: existing, timerCancelled: false }
  }
  const timerCancelled = cancelRuntimeWatchdogLease(db, askId)
  const resolved = resolveLeaseIfActive(db, askId, options?.now)
  if (!resolved) {
    return { released: false, lease: getWatchdogLease(db, askId), timerCancelled }
  }
  await abortCrossBotDispatchStaging(db, existing, options?.pathOptions)
  return { released: true, lease: resolved, timerCancelled }
}
