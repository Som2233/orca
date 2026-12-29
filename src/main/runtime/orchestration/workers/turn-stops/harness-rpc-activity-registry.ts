// Leaf hook registry for harness runtime RPC activity & watchdog lease timers (breaks module cycles).
import type { WatchdogLeaseRecord } from '../../../../bots/execution-surface-lease-record'
import type { OrchestrationDb } from '../../db/orchestration-db'

export type RuntimeRpcActivityLookup = {
  askId?: string | null
  orcaSessionId?: string | null
}

type HarnessRuntimeHooks = {
  recordRpcActivity: (lookup: RuntimeRpcActivityLookup) => number
  armWatchdogLease: (lease: WatchdogLeaseRecord, referenceNow?: number) => boolean
  cancelWatchdogLease: (askId: string) => boolean
}

const hooksByDb = new WeakMap<OrchestrationDb, HarnessRuntimeHooks>()

export function registerHarnessRuntimeHooks(db: OrchestrationDb, hooks: HarnessRuntimeHooks): void {
  hooksByDb.set(db, hooks)
}

export function unregisterHarnessRuntimeHooks(db: OrchestrationDb): void {
  hooksByDb.delete(db)
}

/** Records host-derived RPC activity to refresh `heartbeat_at` on active leases. */
export function recordRuntimeRpcActivity(
  db: OrchestrationDb,
  lookup: RuntimeRpcActivityLookup
): number {
  return hooksByDb.get(db)?.recordRpcActivity(lookup) ?? 0
}

/** Arms the live runtime watchdog SLA timer for a newly acquired or resumed cross-bot lease. */
export function armRuntimeWatchdogLease(
  db: OrchestrationDb,
  lease: WatchdogLeaseRecord,
  referenceNow?: number
): boolean {
  return hooksByDb.get(db)?.armWatchdogLease(lease, referenceNow) ?? false
}

/** Cancels any armed live runtime watchdog SLA timer for `askId`. */
export function cancelRuntimeWatchdogLease(db: OrchestrationDb, askId: string): boolean {
  return hooksByDb.get(db)?.cancelWatchdogLease(askId) ?? false
}
