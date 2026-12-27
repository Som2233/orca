// Live runtime lifecycle wiring for CrossBotAskWatchdog, orca-harness-mcp, and host taint/heartbeat observers.
import { registerHarnessToolEventObserver } from '../../../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { stampSessionTaintedExternal } from '../../../../bots/external-taint-lease-stamp'
import type { WatchdogLeaseRecord } from '../../../../bots/execution-surface-provisioner'
import {
  botToolRelay,
  setRelayHarnessMcpEndpoint
} from '../../../../bots/tool-relay/bot-tool-relay'
import { createOrcaHarnessMcpEndpoint } from '../../../../bots/tool-relay/orca-harness-mcp'
import { registerHarnessAgentStatusObserver } from '../../../../plugins/events/plugin-agent-status-event'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { CrossBotAskWatchdog, type CrossBotAskWatchdogOptions } from './cross-bot-ask-watchdog'

type InstalledHarnessLifecycle = {
  watchdog: CrossBotAskWatchdog
  dispose: () => void
}

const lifecyclesByDb = new WeakMap<OrchestrationDb, InstalledHarnessLifecycle>()

/**
 * Installs live host-side harness runtime hooks for `db`:
 * - Mounts loopback `orca-harness-mcp` inside `botToolRelay` (SRC-14)
 * - Instantiates `CrossBotAskWatchdog` for host-derived heartbeats & SLA timers (SRC-17)
 * - Connects `agent-tool-plugin-hooks` and `plugin-agent-status-event` for heartbeat + external tainting (SRC-17/18)
 */
export function installHarnessRuntimeLifecycle(
  db: OrchestrationDb,
  options: CrossBotAskWatchdogOptions & { mountToolRelay?: boolean; userDataPath?: string } = {}
): InstalledHarnessLifecycle {
  const existing = lifecyclesByDb.get(db)
  if (existing) {
    return existing
  }

  const watchdog = new CrossBotAskWatchdog(db, options)
  const mountRelay = options.mountToolRelay !== false
  if (mountRelay) {
    setRelayHarnessMcpEndpoint(
      botToolRelay,
      createOrcaHarnessMcpEndpoint({ db, userDataPath: options.userDataPath })
    )
  }

  const stopToolObserver = registerHarnessToolEventObserver((event) => {
    watchdog.recordHostActivity(
      { orcaSessionId: event.sessionId ?? null, paneKey: event.paneKey ?? null },
      'tool_hook'
    )
    if (event.touchesExternalWeb && event.sessionId) {
      stampSessionTaintedExternal(db, { orcaSessionId: event.sessionId })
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
    watchdog.dispose()
    if (mountRelay) {
      setRelayHarnessMcpEndpoint(botToolRelay, null)
    }
    lifecyclesByDb.delete(db)
  }

  const installed: InstalledHarnessLifecycle = { watchdog, dispose }
  lifecyclesByDb.set(db, installed)
  return installed
}

export function getInstalledHarnessWatchdog(db: OrchestrationDb): CrossBotAskWatchdog | null {
  return lifecyclesByDb.get(db)?.watchdog ?? null
}

/** Arms the live runtime watchdog SLA timer for a newly acquired cross-bot lease. */
export function armRuntimeWatchdogLease(db: OrchestrationDb, lease: WatchdogLeaseRecord): boolean {
  const watchdog = lifecyclesByDb.get(db)?.watchdog
  if (!watchdog) {
    return false
  }
  watchdog.scheduleSlaTimer(lease.askId, lease.slaDeadlineAt, async () => {
    await watchdog.evaluateSlaDeadline({
      askId: lease.askId,
      probeLiveness: () => 'unverifiable'
    })
  })
  return true
}

/** Cancels any armed live runtime watchdog SLA timer for `askId`. */
export function cancelRuntimeWatchdogLease(db: OrchestrationDb, askId: string): boolean {
  return lifecyclesByDb.get(db)?.watchdog.cancelSlaTimer(askId) ?? false
}

/** Records host-derived RPC activity to refresh `heartbeat_at` on active leases. */
export function recordRuntimeRpcActivity(
  db: OrchestrationDb,
  lookup: { askId?: string | null; orcaSessionId?: string | null }
): number {
  const watchdog = lifecyclesByDb.get(db)?.watchdog
  return watchdog ? watchdog.recordHostActivity(lookup, 'rpc_call') : 0
}
