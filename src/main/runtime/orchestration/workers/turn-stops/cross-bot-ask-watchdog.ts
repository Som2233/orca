// Default-agent adaptive CrossBotAskWatchdog with host-derived heartbeat and TDD diff guard (SRC-17).
import {
  escalateUnverifiableSlaIfActive,
  getWatchdogLease
} from '../../../../bots/execution-surface-provisioner'
import {
  cascadeQueuedSameSessionLeasesToTerminalState,
  type CascadedQueuedLeaseRef
} from '../../../../bots/execution-surface-lock-handover'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  buildIgnoredCommandFailureOutcome,
  cleanupCascadedWatchdogLeases,
  executeDeadlockInterruptEffects,
  handleLiveSlaLiveness,
  ignoredInactiveSlaResult,
  WatchdogSlaTimerMap
} from './cross-bot-ask-watchdog-actions'
import {
  computeCommandFailureTransition,
  isActiveWatchdogLeaseState,
  WATCHDOG_LEASE_TTL_MS,
  type CommandFailureOutcome,
  type CrossBotAskWatchdogOptions,
  type EvaluateSlaDeadlineInput,
  type EvaluateSlaDeadlineResult,
  type HostActivitySource,
  type RecordCommandFailureInput
} from './cross-bot-ask-watchdog-types'
import { cancelRuntimeWatchdogLease } from './harness-rpc-activity-registry'

const EMPTY_CASCADED_LEASES: readonly CascadedQueuedLeaseRef[] = []

export {
  resolveEffectiveSlaMs,
  WATCHDOG_CONSECUTIVE_FAILURE_THRESHOLD,
  WATCHDOG_LEASE_TTL_MS,
  WATCHDOG_STALL_TOOL_STEPS_THRESHOLD,
  type CommandFailureOutcome,
  type CrossBotAskWatchdogOptions,
  type EvaluateSlaDeadlineInput,
  type EvaluateSlaDeadlineResult,
  type HostActivitySource,
  type RecordCommandFailureInput,
  type WatchdogLivenessState
} from './cross-bot-ask-watchdog-types'

/**
 * Host-driven watchdog for cross-bot asks:
 * - Refreshes `heartbeat_at` from host activity streams (zero agent self-renewal)
 * - Protects TDD loops by resetting failure counters when workspace diff fingerprint changes
 * - Interrupts 0-diff deadlocks adaptively based on default agent capabilities
 * - Evaluates SLA deadlines with `slaOverrideMs` and freezes `unverifiable` leases without dual-spawning
 */
export class CrossBotAskWatchdog {
  private readonly nowFn: () => number
  private readonly slaTimers: WatchdogSlaTimerMap
  private readonly lastFailedCommand = new Map<string, string>()

  constructor(
    private readonly db: OrchestrationDb,
    private readonly options: CrossBotAskWatchdogOptions = {}
  ) {
    this.nowFn = options.now ?? Date.now
    this.slaTimers = new WatchdogSlaTimerMap(
      this.nowFn,
      options.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      options.clearTimer ?? ((handle) => clearTimeout(handle))
    )
  }

  /** Refreshes `heartbeat_at` and 3-minute lease TTL from host-observed activity. */
  recordHostActivity(
    lookup: { askId?: string | null; orcaSessionId?: string | null; paneKey?: string | null },
    _source: HostActivitySource,
    now = this.nowFn()
  ): number {
    const askId = lookup.askId?.trim() || null
    const sessionId = lookup.orcaSessionId?.trim() || null
    const paneKey = lookup.paneKey?.trim() || null
    if (!askId && !sessionId && !paneKey) {
      return 0
    }
    const expiresAt = now + WATCHDOG_LEASE_TTL_MS
    return runLifecycleWriteTransaction(this.db.db, 'watchdog_host_heartbeat', () => {
      const res = this.db.db
        .prepare(
          `UPDATE cross_bot_watchdog_leases
           SET heartbeat_at = ?, expires_at = ?, updated_at = ?
           WHERE state IN ('active', 'nudged')
             AND ((? IS NOT NULL AND ask_id = ?)
               OR (? IS NOT NULL AND orca_session_id = ?)
               OR (? IS NOT NULL AND pane_key = ?))`
        )
        .run(now, expiresAt, now, askId, askId, sessionId, sessionId, paneKey, paneKey)
      return Number(res.changes)
    })
  }

  /** Resets failure/stall counters when genuine progress or a diff change occurs. */
  recordProgress(
    askId: string,
    workspaceDiffFingerprint?: string | null,
    now = this.nowFn()
  ): void {
    this.lastFailedCommand.delete(askId)
    runLifecycleWriteTransaction(this.db.db, 'watchdog_record_progress', () => {
      this.db.db
        .prepare(
          `UPDATE cross_bot_watchdog_leases
           SET consecutive_same_cmd_failures = 0,
               tool_steps_since_progress = 0,
               last_failure_diff_fingerprint = COALESCE(?, last_failure_diff_fingerprint),
               heartbeat_at = ?,
               expires_at = ?,
               updated_at = ?
           WHERE ask_id = ? AND state IN ('active', 'nudged')`
        )
        .run(workspaceDiffFingerprint ?? null, now, now + WATCHDOG_LEASE_TTL_MS, now, askId)
    })
  }

  /**
   * TDD Diff Guard: only increments `consecutive_same_cmd_failures` and triggers deadlock
   * interruption when the workspace diff fingerprint is unchanged (0-diff deadlock).
   * Whenever code changed between test runs, the failure counter resets to 1.
   */
  async recordCommandFailure(input: RecordCommandFailureInput): Promise<CommandFailureOutcome> {
    const now = input.now ?? this.nowFn()
    const prevCommand = this.lastFailedCommand.get(input.askId)
    const state = runLifecycleWriteTransaction(this.db.db, 'watchdog_command_failure', () => {
      const row = this.db.db
        .prepare(
          `SELECT state, consecutive_same_cmd_failures, tool_steps_since_progress, last_failure_diff_fingerprint
           FROM cross_bot_watchdog_leases
           WHERE ask_id = ?`
        )
        .get(input.askId)
      if (!row) {
        throw new Error(`Watchdog lease ${input.askId} not found`)
      }
      if (!isActiveWatchdogLeaseState(row.state)) {
        return {
          ignored: true,
          diffChangedReset: false,
          consecutiveSameCmdFailures: Number(row.consecutive_same_cmd_failures),
          toolStepsSinceProgress: Number(row.tool_steps_since_progress),
          shouldInterrupt: false,
          lease: getWatchdogLease(this.db, input.askId)!,
          cascaded: EMPTY_CASCADED_LEASES
        }
      }
      const { diffChanged, nextConsecutive, nextSteps, shouldInterrupt } =
        computeCommandFailureTransition({
          prevDiff:
            typeof row.last_failure_diff_fingerprint === 'string'
              ? row.last_failure_diff_fingerprint
              : null,
          prevCommand,
          commandKey: input.commandKey,
          workspaceDiffFingerprint: input.workspaceDiffFingerprint,
          consecutiveFailures: Number(row.consecutive_same_cmd_failures),
          toolSteps: Number(row.tool_steps_since_progress)
        })
      const flag = shouldInterrupt ? 1 : 0
      const res = this.db.db
        .prepare(
          `UPDATE cross_bot_watchdog_leases
           SET consecutive_same_cmd_failures = ?, tool_steps_since_progress = ?,
               last_failure_diff_fingerprint = ?, heartbeat_at = ?, expires_at = ?,
               state = CASE WHEN ? = 1 THEN 'interrupted' ELSE state END,
               bound_turn_id = CASE WHEN ? = 1 THEN NULL ELSE bound_turn_id END,
               lease_epoch = CASE WHEN ? = 1 THEN lease_epoch + 1 ELSE lease_epoch END,
               updated_at = ?
           WHERE ask_id = ? AND state IN ('active', 'nudged')`
        )
        .run(
          nextConsecutive,
          nextSteps,
          input.workspaceDiffFingerprint,
          now,
          now + WATCHDOG_LEASE_TTL_MS,
          flag,
          flag,
          flag,
          now,
          input.askId
        )
      const updatedLease = getWatchdogLease(this.db, input.askId)!
      const changed = Number(res.changes) > 0
      const transitionedInterrupt = shouldInterrupt && changed
      const cascaded = transitionedInterrupt
        ? cascadeQueuedSameSessionLeasesToTerminalState(this.db, updatedLease, 'interrupted', now)
        : []
      return {
        ignored: !changed,
        diffChangedReset: diffChanged,
        consecutiveSameCmdFailures: nextConsecutive,
        toolStepsSinceProgress: nextSteps,
        shouldInterrupt: transitionedInterrupt,
        lease: updatedLease,
        cascaded
      }
    })

    if (state.ignored) {
      return buildIgnoredCommandFailureOutcome(state)
    }

    this.lastFailedCommand.set(input.askId, input.commandKey)
    let interruptStrategy: CommandFailureOutcome['interruptStrategy'] = 'none'
    if (state.shouldInterrupt) {
      this.cancelSlaTimer(input.askId)
      cancelRuntimeWatchdogLease(this.db, input.askId)
      await cleanupCascadedWatchdogLeases(
        this.db,
        state.cascaded,
        (askId) => this.cancelSlaTimer(askId),
        this.options.pathOptions
      )
      interruptStrategy = await executeDeadlockInterruptEffects({
        db: this.db,
        lease: state.lease,
        failureInput: input,
        options: this.options,
        consecutiveSameCmdFailures: state.consecutiveSameCmdFailures,
        toolStepsSinceProgress: state.toolStepsSinceProgress,
        now
      })
    }

    return {
      lease: state.lease,
      diffChangedReset: state.diffChangedReset,
      consecutiveSameCmdFailures: state.consecutiveSameCmdFailures,
      toolStepsSinceProgress: state.toolStepsSinceProgress,
      interrupted: state.shouldInterrupt,
      interruptStrategy
    }
  }

  scheduleSlaTimer(
    askId: string,
    deadlineAt: number,
    onDeadline: () => void | Promise<void>
  ): void {
    this.slaTimers.schedule(askId, deadlineAt, onDeadline)
  }

  cancelSlaTimer(askId: string): boolean {
    return this.slaTimers.cancel(askId)
  }

  dispose(): void {
    this.slaTimers.clear()
    this.lastFailedCommand.clear()
  }

  /** Evaluates an SLA deadline via liveness probe; `unverifiable` freezes lease and never dual-spawns. */
  async evaluateSlaDeadline(input: EvaluateSlaDeadlineInput): Promise<EvaluateSlaDeadlineResult> {
    const now = input.now ?? this.nowFn()
    this.cancelSlaTimer(input.askId)
    const initial = getWatchdogLease(this.db, input.askId)
    if (!initial) {
      throw new Error(`Watchdog lease ${input.askId} not found`)
    }
    if (!isActiveWatchdogLeaseState(initial.state)) {
      return ignoredInactiveSlaResult('unverifiable', initial)
    }
    const liveness = await input.probeLiveness()
    if (liveness === 'exited') {
      const outcome = runLifecycleWriteTransaction(this.db.db, 'watchdog_sla_expired', () => {
        const res = this.db.db
          .prepare(
            `UPDATE cross_bot_watchdog_leases
             SET state = 'expired', bound_turn_id = NULL, lease_epoch = lease_epoch + 1, updated_at = ?
             WHERE ask_id = ? AND state IN ('active', 'nudged')`
          )
          .run(now, input.askId)
        const current = getWatchdogLease(this.db, input.askId)!
        if (Number(res.changes) === 0) {
          return { transitioned: false, lease: current, cascaded: EMPTY_CASCADED_LEASES }
        }
        const cascaded = cascadeQueuedSameSessionLeasesToTerminalState(
          this.db,
          current,
          'expired',
          now
        )
        return { transitioned: true, lease: current, cascaded }
      })
      if (!outcome.transitioned) {
        return ignoredInactiveSlaResult(liveness, outcome.lease)
      }
      await cleanupCascadedWatchdogLeases(
        this.db,
        outcome.cascaded,
        (askId) => this.cancelSlaTimer(askId),
        this.options.pathOptions
      )
      return {
        liveness,
        action: 'expired_safe_redispatch',
        allowRedispatch: true,
        lease: outcome.lease
      }
    }
    if (liveness === 'live') {
      const lease = getWatchdogLease(this.db, input.askId)!
      if (!isActiveWatchdogLeaseState(lease.state)) {
        return ignoredInactiveSlaResult(liveness, lease)
      }
      return handleLiveSlaLiveness(this.db, input, lease, this.options.interruptTurn)
    }
    const escalated = escalateUnverifiableSlaIfActive(this.db, input.askId, now)
    if (!escalated) {
      return ignoredInactiveSlaResult(liveness, getWatchdogLease(this.db, input.askId)!)
    }
    return { liveness, action: 'escalated_frozen', allowRedispatch: false, lease: escalated }
  }
}
