// Side-effect helpers for CrossBotAskWatchdog deadlock interruption and cascaded lease cleanup.
import type { MountPathValidationOptions } from '../../../../bot-capabilities/mount-path-policy'
import {
  cascadeQueuedSameSessionLeasesToTerminalState,
  type CascadedQueuedLeaseRef
} from '../../../../bots/execution-surface-lock-handover'
import {
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../../bots/execution-surface-provisioner'
import { hasFrozenSameSessionLease } from '../../../../bots/execution-surface-session-fencing'
import { abortWatchdogLeaseStagingDirs } from '../../../../bots/execution-surface-staging'
import { transcribePitfallNote } from '../../../../memory/event-note-transcriber'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { INTERRUPT_UNAVAILABLE } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { interruptWorkerTurnAndNudge } from '../../../rpc/methods/orchestration/messaging/worker-turn-interrupt'
import {
  isActiveWatchdogLeaseState,
  type CommandFailureOutcome,
  type CrossBotAskWatchdogOptions,
  type EvaluateSlaDeadlineInput,
  type EvaluateSlaDeadlineResult,
  type RecordCommandFailureInput,
  type WatchdogLivenessState
} from './cross-bot-ask-watchdog-types'
import { cancelRuntimeWatchdogLease } from './harness-rpc-activity-registry'

const EMPTY_CASCADED_LEASES: readonly CascadedQueuedLeaseRef[] = []

/** Pre-transaction entry guard for `recordCommandFailure`: throws if missing, returns ignored outcome if inactive or session-frozen. */
export function checkCommandFailureEntryGuard(
  db: OrchestrationDb,
  askId: string
): CommandFailureOutcome | null {
  const row = db.db
    .prepare(
      `SELECT state, consecutive_same_cmd_failures, tool_steps_since_progress
       FROM cross_bot_watchdog_leases WHERE ask_id = ?`
    )
    .get(askId)
  if (!row) {
    throw new Error(`Watchdog lease ${askId} not found`)
  }
  const lease = getWatchdogLease(db, askId)!
  if (!isActiveWatchdogLeaseState(row.state) || hasFrozenSameSessionLease(db, lease)) {
    return buildIgnoredCommandFailureOutcome({
      lease,
      consecutiveSameCmdFailures: Number(row.consecutive_same_cmd_failures),
      toolStepsSinceProgress: Number(row.tool_steps_since_progress)
    })
  }
  return null
}

/** Expires an active/nudged lease inside the caller's write transaction unless frozen; cascades queued rows. */
export function applySlaExpiryIfActiveAndUnfrozenInTx(
  db: OrchestrationDb,
  askId: string,
  now: number
): {
  transitioned: boolean
  lease: WatchdogLeaseRecord
  cascaded: readonly CascadedQueuedLeaseRef[]
} {
  const before = getWatchdogLease(db, askId)!
  if (!isActiveWatchdogLeaseState(before.state) || hasFrozenSameSessionLease(db, before)) {
    return { transitioned: false, lease: before, cascaded: EMPTY_CASCADED_LEASES }
  }
  const res = db.db
    .prepare(
      `UPDATE cross_bot_watchdog_leases
       SET state = 'expired', bound_turn_id = NULL, lease_epoch = lease_epoch + 1, updated_at = ?
       WHERE ask_id = ? AND state IN ('active', 'nudged')`
    )
    .run(now, askId)
  const current = getWatchdogLease(db, askId)!
  if (Number(res.changes) === 0) {
    return { transitioned: false, lease: current, cascaded: EMPTY_CASCADED_LEASES }
  }
  const cascaded = cascadeQueuedSameSessionLeasesToTerminalState(db, current, 'expired', now)
  return { transitioned: true, lease: current, cascaded }
}

export function dispatchWatchdogTurnInterrupt(
  db: OrchestrationDb,
  target: string,
  askId: string,
  customInterrupt?: (target: string, askId: string) => void
): void {
  if (customInterrupt) {
    customInterrupt(target, askId)
  } else {
    interruptWorkerTurnAndNudge(
      db,
      target,
      () => {},
      () => INTERRUPT_UNAVAILABLE
    )
  }
}

export async function cleanupAbnormalWatchdogLeases(
  db: OrchestrationDb,
  primary: WatchdogLeaseRecord,
  cascaded: readonly CascadedQueuedLeaseRef[],
  cancelLocalTimer: (askId: string) => boolean,
  pathOptions?: MountPathValidationOptions
): Promise<void> {
  cancelLocalTimer(primary.askId)
  cancelRuntimeWatchdogLease(db, primary.askId)
  await abortWatchdogLeaseStagingDirs(primary, pathOptions)
  for (const lease of cascaded) {
    cancelLocalTimer(lease.askId)
    cancelRuntimeWatchdogLease(db, lease.askId)
    await abortWatchdogLeaseStagingDirs(lease, pathOptions)
  }
}

export async function executeDeadlockInterruptEffects(input: {
  db: OrchestrationDb
  lease: WatchdogLeaseRecord
  failureInput: RecordCommandFailureInput
  options: CrossBotAskWatchdogOptions
  consecutiveSameCmdFailures: number
  toolStepsSinceProgress: number
  now: number
}): Promise<CommandFailureOutcome['interruptStrategy']> {
  let interruptStrategy: CommandFailureOutcome['interruptStrategy']
  if (input.failureInput.supportsTurnInterrupt) {
    dispatchWatchdogTurnInterrupt(
      input.db,
      input.failureInput.interruptTarget ?? input.lease.targetChatId,
      input.failureInput.askId,
      input.options.interruptTurn
    )
    interruptStrategy = 'worker_turn_interrupt'
  } else if (input.options.fallbackSignalProcess) {
    input.options.fallbackSignalProcess(input.failureInput.askId)
    interruptStrategy = 'process_signal'
  } else {
    interruptStrategy = 'escalated'
  }
  if (input.failureInput.scopeKey) {
    await transcribePitfallNote({
      scope: input.failureInput.scopeKey,
      reason: 'watchdog_deadlock_interrupt',
      summary: `0-diff deadlock interrupted after ${input.consecutiveSameCmdFailures} consecutive failures of "${input.failureInput.commandKey}"`,
      evidenceLines: [
        `diffFingerprint=${input.failureInput.workspaceDiffFingerprint}`,
        `toolStepsSinceProgress=${input.toolStepsSinceProgress}`
      ],
      callerSessionId: input.lease.orcaSessionId,
      dispatchId: input.lease.dispatchId,
      askId: input.failureInput.askId,
      db: input.db,
      memoryRoot: input.failureInput.memoryRoot ?? input.options.memoryRoot,
      now: new Date(input.now)
    })
  }
  return interruptStrategy
}

export function ignoredInactiveSlaResult(
  liveness: WatchdogLivenessState,
  lease: WatchdogLeaseRecord
): EvaluateSlaDeadlineResult {
  return { liveness, action: 'ignored_inactive_lease', allowRedispatch: false, lease }
}

export async function handleLiveSlaLiveness(
  db: OrchestrationDb,
  input: EvaluateSlaDeadlineInput,
  lease: WatchdogLeaseRecord,
  customInterrupt?: (target: string, askId: string) => void
): Promise<EvaluateSlaDeadlineResult> {
  if (input.supportsTurnInterrupt) {
    dispatchWatchdogTurnInterrupt(
      db,
      input.interruptTarget ?? lease.targetChatId,
      input.askId,
      customInterrupt
    )
    return { liveness: 'live', action: 'interrupted_live_turn', allowRedispatch: false, lease }
  }
  if (input.signalProcess) {
    await input.signalProcess()
    return { liveness: 'live', action: 'signaled_live_process', allowRedispatch: false, lease }
  }
  return { liveness: 'live', action: 'wait_hard_cap', allowRedispatch: false, lease }
}

export function buildIgnoredCommandFailureOutcome(state: {
  lease: WatchdogLeaseRecord
  consecutiveSameCmdFailures: number
  toolStepsSinceProgress: number
}): CommandFailureOutcome {
  return {
    lease: state.lease,
    diffChangedReset: false,
    consecutiveSameCmdFailures: state.consecutiveSameCmdFailures,
    toolStepsSinceProgress: state.toolStepsSinceProgress,
    interrupted: false,
    interruptStrategy: 'none'
  }
}

const MAX_SET_TIMEOUT_MS = 2_147_483_647

export class WatchdogSlaTimerMap {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly nowFn: () => number,
    private readonly setTimerFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
    private readonly clearTimerFn: (handle: ReturnType<typeof setTimeout>) => void
  ) {}

  schedule(
    askId: string,
    deadlineAt: number,
    onDeadline: () => void | Promise<void>,
    referenceNow?: number
  ): void {
    this.cancel(askId)
    const now = referenceNow ?? this.nowFn()
    const remaining = Math.max(0, deadlineAt - now)
    const delayMs = Math.min(remaining, MAX_SET_TIMEOUT_MS)
    const handle = this.setTimerFn(() => {
      this.timers.delete(askId)
      if (remaining > MAX_SET_TIMEOUT_MS && this.nowFn() < deadlineAt) {
        this.schedule(askId, deadlineAt, onDeadline)
        return
      }
      void onDeadline()
    }, delayMs)
    this.timers.set(askId, handle)
  }

  cancel(askId: string): boolean {
    const handle = this.timers.get(askId)
    if (handle === undefined) {
      return false
    }
    this.clearTimerFn(handle)
    this.timers.delete(askId)
    return true
  }

  clear(): void {
    for (const handle of this.timers.values()) {
      this.clearTimerFn(handle)
    }
    this.timers.clear()
  }
}
