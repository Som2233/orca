// Live runtime lifecycle wiring for CrossBotAskWatchdog, orca-harness-mcp, and host taint/heartbeat observers.
import { registerHarnessToolEventObserver } from '../../../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import {
  inferScopeFromMemoryPath,
  recordMemoryHit,
  recordObservedMemoryRead
} from '../../../../memory/workflow-hit-tracker'
import { stampSessionTaintedExternal } from '../../../../bots/external-taint-lease-stamp'
import {
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../../bots/execution-surface-provisioner'
import {
  hasFrozenSameSessionLease,
  listSameSessionActiveWatchdogLeases
} from '../../../../bots/execution-surface-session-fencing'
import {
  botToolRelay,
  setRelayHarnessMcpEndpoint
} from '../../../../bots/tool-relay/bot-tool-relay'
import {
  createOrcaHarnessMcpEndpoint,
  type HarnessMcpToolContext
} from '../../../../bots/tool-relay/orca-harness-mcp'
import {
  HostOutboxDispatcher,
  type OutboxDeliveryAdapter
} from '../../../../notifications/host-outbox-dispatcher'
import { registerHarnessAgentStatusObserver } from '../../../../plugins/events/plugin-agent-status-event'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { resumeLeaseAfterAuthChallenge } from './auth-challenge-guard'
import { CrossBotAskWatchdog, type CrossBotAskWatchdogOptions } from './cross-bot-ask-watchdog'
import { buildLiveHarnessMcpCallbacks } from './harness-mcp-live-callbacks'
import {
  computeWorkspaceDiffFingerprint,
  interruptRuntimeLeaseTurn,
  probeRuntimeLeaseLiveness,
  type RuntimeWatchdogProbeDeps
} from './harness-runtime-probes'

import {
  armRuntimeWatchdogLease,
  registerHarnessRuntimeHooks,
  unregisterHarnessRuntimeHooks
} from './harness-rpc-activity-registry'

export {
  computeWorkspaceDiffFingerprint,
  interruptRuntimeLeaseTurn,
  probeRuntimeLeaseLiveness,
  type RuntimeWatchdogProbeDeps,
  type StructuredHostProbeHandle
} from './harness-runtime-probes'
export {
  armRuntimeWatchdogLease,
  cancelRuntimeWatchdogLease,
  recordRuntimeRpcActivity
} from './harness-rpc-activity-registry'

type InstalledHarnessLifecycle = {
  watchdog: CrossBotAskWatchdog
  outboxDispatcher: HostOutboxDispatcher
  probeDeps: RuntimeWatchdogProbeDeps
  nowFn: () => number
  dispose: () => void
}

export type InstallHarnessRuntimeLifecycleOptions = CrossBotAskWatchdogOptions &
  RuntimeWatchdogProbeDeps & {
    mountToolRelay?: boolean
    userDataPath?: string
    notifyMessageArrived?: (to: string, type: string) => void
    deliverOutboxIntent?: OutboxDeliveryAdapter
    runBrowserTool?: (
      toolName: string,
      args: Record<string, unknown>,
      ctx: HarnessMcpToolContext
    ) => Promise<unknown>
    computeDiffFingerprint?: (cwd?: string | null) => Promise<string>
  }

const lifecyclesByDb = new WeakMap<OrchestrationDb, InstalledHarnessLifecycle>()

function findActiveLeaseForToolEvent(
  db: OrchestrationDb,
  sessionId: string | undefined,
  paneKey: string | undefined
): WatchdogLeaseRecord | null {
  const s = sessionId?.trim() || null
  const p = paneKey?.trim() || null
  if (!s && !p) {
    return null
  }
  const row = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE state IN ('active', 'nudged')
         AND ((? IS NOT NULL AND orca_session_id = ?) OR (? IS NOT NULL AND pane_key = ?))
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(s, s, p, p)
  return row && typeof row.ask_id === 'string' ? getWatchdogLease(db, row.ask_id) : null
}

/**
 * Installs live host-side harness runtime hooks for `db`:
 * - Mounts loopback `orca-harness-mcp` inside `botToolRelay` with live callbacks (SRC-14/B-02)
 * - Instantiates `CrossBotAskWatchdog` with real turn interrupt & liveness probes (SRC-17/B-04)
 * - Connects tool hooks and agent status streams for heartbeat, tainting, and 0-diff TDD guard
 */
export function installHarnessRuntimeLifecycle(
  db: OrchestrationDb,
  options: InstallHarnessRuntimeLifecycleOptions = {}
): InstalledHarnessLifecycle {
  const existing = lifecyclesByDb.get(db)
  if (existing) {
    return existing
  }

  const probeDeps: RuntimeWatchdogProbeDeps = {
    hostOverride: options.hostOverride,
    isTerminalAlive: options.isTerminalAlive,
    interruptTerminal: options.interruptTerminal
  }
  const watchdog = new CrossBotAskWatchdog(db, {
    ...options,
    interruptTurn:
      options.interruptTurn ??
      ((target, askId) => {
        interruptRuntimeLeaseTurn(db, target, askId, probeDeps)
      })
  })
  const outboxDispatcher = new HostOutboxDispatcher(db, {
    deliver: options.deliverOutboxIntent
  })

  const mountRelay = options.mountToolRelay !== false
  if (mountRelay) {
    const liveCallbacks = buildLiveHarnessMcpCallbacks({
      db,
      watchdog,
      userDataPath: options.userDataPath,
      memoryRoot: options.memoryRoot,
      notifyMessageArrived: options.notifyMessageArrived,
      runBrowserTool: options.runBrowserTool
    })
    setRelayHarnessMcpEndpoint(
      botToolRelay,
      createOrcaHarnessMcpEndpoint({
        db,
        userDataPath: options.userDataPath,
        memoryRoot: options.memoryRoot,
        ...liveCallbacks
      })
    )
  }

  const diffFingerprinter = options.computeDiffFingerprint ?? computeWorkspaceDiffFingerprint
  const stopToolObserver = registerHarnessToolEventObserver((event) => {
    watchdog.recordHostActivity(
      { orcaSessionId: event.sessionId ?? null, paneKey: event.paneKey ?? null },
      'tool_hook'
    )
    if (event.touchesExternalWeb && event.sessionId) {
      stampSessionTaintedExternal(db, { orcaSessionId: event.sessionId })
    }
    if (event.phase === 'after' && event.memoryReadPath) {
      const readLease = findActiveLeaseForToolEvent(db, event.sessionId, event.paneKey)
      recordObservedMemoryRead(
        [readLease?.askId, readLease?.orcaSessionId, readLease?.targetChatId, event.sessionId],
        event.memoryReadPath
      )
      void recordMemoryHit(
        {
          path: event.memoryReadPath,
          scope: inferScopeFromMemoryPath(event.memoryReadPath),
          runId: readLease?.dispatchId ?? undefined,
          actor: readLease?.targetBot ?? event.sessionId ?? 'agent',
          used: false
        },
        { memoryRoot: options.memoryRoot }
      ).catch(() => undefined)
    }
    if (event.phase === 'after' && event.failed) {
      const activeLease = findActiveLeaseForToolEvent(db, event.sessionId, event.paneKey)
      if (activeLease) {
        void diffFingerprinter(event.workspaceDir)
          .then((fingerprint) =>
            watchdog.recordCommandFailure({
              askId: activeLease.askId,
              commandKey: event.commandKey ?? event.toolName,
              workspaceDiffFingerprint: fingerprint,
              supportsTurnInterrupt: true,
              interruptTarget: activeLease.targetChatId,
              scopeKey: `bot-${activeLease.targetBot}`,
              memoryRoot: options.memoryRoot
            })
          )
          .catch(() => undefined)
      }
    }
  })

  const stopStatusObserver = registerHarnessAgentStatusObserver((payload) => {
    watchdog.recordHostActivity(
      { orcaSessionId: payload.sessionId ?? null, paneKey: payload.paneKey },
      'structured_stream'
    )
  })

  const dispose = (): void => {
    stopToolObserver()
    stopStatusObserver()
    outboxDispatcher.dispose()
    watchdog.dispose()
    if (mountRelay) {
      setRelayHarnessMcpEndpoint(botToolRelay, null)
    }
    unregisterHarnessRuntimeHooks(db)
    lifecyclesByDb.delete(db)
  }

  registerHarnessRuntimeHooks(db, {
    recordRpcActivity: (lookup) => watchdog.recordHostActivity(lookup, 'rpc_call'),
    armWatchdogLease: (lease, referenceNow) => {
      watchdog.scheduleSlaTimer(
        lease.askId,
        lease.slaDeadlineAt,
        async () => {
          const current = getWatchdogLease(db, lease.askId) ?? lease
          await watchdog.evaluateSlaDeadline({
            askId: lease.askId,
            supportsTurnInterrupt: true,
            interruptTarget: current.targetChatId,
            probeLiveness: () => probeRuntimeLeaseLiveness(current, probeDeps)
          })
        },
        referenceNow
      )
      return true
    },
    cancelWatchdogLease: (askId) => watchdog.cancelSlaTimer(askId)
  })
  const installed: InstalledHarnessLifecycle = {
    watchdog,
    outboxDispatcher,
    probeDeps,
    nowFn: options.now ?? Date.now,
    dispose
  }
  lifecyclesByDb.set(db, installed)
  return installed
}

export function getInstalledHarnessWatchdog(db: OrchestrationDb): CrossBotAskWatchdog | null {
  return lifecyclesByDb.get(db)?.watchdog ?? null
}

export function getInstalledHostOutboxDispatcher(db: OrchestrationDb): HostOutboxDispatcher | null {
  return lifecyclesByDb.get(db)?.outboxDispatcher ?? null
}

/** Resumes a paused auth-challenge lease (`lease_epoch + 1`) and re-arms primary + queued SLA timers. */
export function resumeRuntimeAuthChallengeLease(
  db: OrchestrationDb,
  input: {
    askId: string
    newTurnId: string
    newProcessIncarnation?: string | null
    slaOverrideMs?: number
    now?: number
  }
): WatchdogLeaseRecord {
  const effectiveNow = input.now ?? lifecyclesByDb.get(db)?.nowFn() ?? Date.now()
  const resumed = resumeLeaseAfterAuthChallenge(db, { ...input, now: effectiveNow })
  armRuntimeWatchdogLease(db, resumed, input.now)
  if (!hasFrozenSameSessionLease(db, resumed)) {
    for (const queued of listSameSessionActiveWatchdogLeases(db, resumed, {
      excludeAskId: resumed.askId
    })) {
      armRuntimeWatchdogLease(db, queued, input.now)
    }
  }
  return resumed
}
