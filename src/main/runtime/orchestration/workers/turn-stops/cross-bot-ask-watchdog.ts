// Default-agent adaptive CrossBotAskWatchdog with host-derived heartbeat and TDD diff guard (SRC-17).
import {
  escalateUnverifiableSla,
  getWatchdogLease
} from '../../../../bots/execution-surface-provisioner'
import { promoteQueuedSameSessionSurfaceLock } from '../../../../bots/execution-surface-lock-handover'
import { transcribePitfallNote } from '../../../../memory/event-note-transcriber'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { INTERRUPT_UNAVAILABLE } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { interruptWorkerTurnAndNudge } from '../../../rpc/methods/orchestration/messaging/worker-turn-interrupt'
import {
  WATCHDOG_CONSECUTIVE_FAILURE_THRESHOLD,
  WATCHDOG_LEASE_TTL_MS,
  WATCHDOG_STALL_TOOL_STEPS_THRESHOLD,
  type CommandFailureOutcome,
  type CrossBotAskWatchdogOptions,
  type EvaluateSlaDeadlineInput,
  type EvaluateSlaDeadlineResult,
  type HostActivitySource,
  type RecordCommandFailureInput
} from './cross-bot-ask-watchdog-types'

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
  private readonly setTimerFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimerFn: (handle: ReturnType<typeof setTimeout>) => void
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly lastFailedCommand = new Map<string, string>()

  constructor(
    private readonly db: OrchestrationDb,
    private readonly options: CrossBotAskWatchdogOptions = {}
  ) {
    this.nowFn = options.now ?? Date.now
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn = options.clearTimer ?? ((handle) => clearTimeout(handle))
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
          `SELECT consecutive_same_cmd_failures, tool_steps_since_progress, last_failure_diff_fingerprint
           FROM cross_bot_watchdog_leases
           WHERE ask_id = ?`
        )
        .get(input.askId)
      if (!row) {
        throw new Error(`Watchdog lease ${input.askId} not found`)
      }
      const prevDiff =
        typeof row.last_failure_diff_fingerprint === 'string'
          ? row.last_failure_diff_fingerprint
          : null
      const diffChanged = prevDiff !== null && prevDiff !== input.workspaceDiffFingerprint
      const sameCommand = prevCommand === undefined || prevCommand === input.commandKey

      const nextConsecutive = diffChanged
        ? 1
        : prevDiff === null || !sameCommand
          ? 1
          : Number(row.consecutive_same_cmd_failures) + 1
      const nextSteps = diffChanged ? 0 : Number(row.tool_steps_since_progress) + 1
      const shouldInterrupt =
        !diffChanged &&
        (nextConsecutive >= WATCHDOG_CONSECUTIVE_FAILURE_THRESHOLD ||
          nextSteps >= WATCHDOG_STALL_TOOL_STEPS_THRESHOLD)

      this.db.db
        .prepare(
          `UPDATE cross_bot_watchdog_leases
           SET consecutive_same_cmd_failures = ?,
               tool_steps_since_progress = ?,
               last_failure_diff_fingerprint = ?,
               heartbeat_at = ?,
               expires_at = ?,
               state = CASE WHEN ? = 1 THEN 'interrupted' ELSE state END,
               bound_turn_id = CASE WHEN ? = 1 THEN NULL ELSE bound_turn_id END,
               lease_epoch = CASE WHEN ? = 1 THEN lease_epoch + 1 ELSE lease_epoch END,
               updated_at = ?
           WHERE ask_id = ?`
        )
        .run(
          nextConsecutive,
          nextSteps,
          input.workspaceDiffFingerprint,
          now,
          now + WATCHDOG_LEASE_TTL_MS,
          shouldInterrupt ? 1 : 0,
          shouldInterrupt ? 1 : 0,
          shouldInterrupt ? 1 : 0,
          now,
          input.askId
        )

      const updatedLease = getWatchdogLease(this.db, input.askId)!
      if (shouldInterrupt && updatedLease.surfaceLockKey) {
        promoteQueuedSameSessionSurfaceLock(this.db, updatedLease)
      }
      return {
        diffChangedReset: diffChanged,
        consecutiveSameCmdFailures: nextConsecutive,
        toolStepsSinceProgress: nextSteps,
        shouldInterrupt,
        lease: updatedLease
      }
    })

    this.lastFailedCommand.set(input.askId, input.commandKey)
    let interruptStrategy: CommandFailureOutcome['interruptStrategy'] = 'none'
    if (state.shouldInterrupt) {
      this.cancelSlaTimer(input.askId)
      if (input.supportsTurnInterrupt) {
        const target = input.interruptTarget ?? state.lease.targetChatId
        if (this.options.interruptTurn) {
          this.options.interruptTurn(target, input.askId)
        } else {
          interruptWorkerTurnAndNudge(
            this.db,
            target,
            () => {},
            () => INTERRUPT_UNAVAILABLE
          )
        }
        interruptStrategy = 'worker_turn_interrupt'
      } else if (this.options.fallbackSignalProcess) {
        this.options.fallbackSignalProcess(input.askId)
        interruptStrategy = 'process_signal'
      } else {
        interruptStrategy = 'escalated'
      }
      if (input.scopeKey) {
        await transcribePitfallNote({
          scope: input.scopeKey,
          reason: 'watchdog_deadlock_interrupt',
          summary: `0-diff deadlock interrupted after ${state.consecutiveSameCmdFailures} consecutive failures of "${input.commandKey}"`,
          evidenceLines: [
            `diffFingerprint=${input.workspaceDiffFingerprint}`,
            `toolStepsSinceProgress=${state.toolStepsSinceProgress}`
          ],
          callerSessionId: state.lease.orcaSessionId,
          dispatchId: state.lease.dispatchId,
          askId: input.askId,
          db: this.db,
          memoryRoot: input.memoryRoot ?? this.options.memoryRoot,
          now: new Date(now)
        })
      }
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
    this.cancelSlaTimer(askId)
    const delayMs = Math.max(0, deadlineAt - this.nowFn())
    const handle = this.setTimerFn(() => {
      this.timers.delete(askId)
      void onDeadline()
    }, delayMs)
    this.timers.set(askId, handle)
  }

  cancelSlaTimer(askId: string): boolean {
    const handle = this.timers.get(askId)
    if (handle === undefined) {
      return false
    }
    this.clearTimerFn(handle)
    this.timers.delete(askId)
    return true
  }

  dispose(): void {
    for (const handle of this.timers.values()) {
      this.clearTimerFn(handle)
    }
    this.timers.clear()
    this.lastFailedCommand.clear()
  }

  /** Evaluates an SLA deadline via liveness probe; `unverifiable` freezes lease and never dual-spawns. */
  async evaluateSlaDeadline(input: EvaluateSlaDeadlineInput): Promise<EvaluateSlaDeadlineResult> {
    const now = input.now ?? this.nowFn()
    this.cancelSlaTimer(input.askId)
    const liveness = await input.probeLiveness()
    if (liveness === 'exited') {
      const lease = runLifecycleWriteTransaction(this.db.db, 'watchdog_sla_expired', () => {
        this.db.db
          .prepare(
            `UPDATE cross_bot_watchdog_leases
             SET state = 'expired', bound_turn_id = NULL, lease_epoch = lease_epoch + 1, updated_at = ?
             WHERE ask_id = ?`
          )
          .run(now, input.askId)
        const expired = getWatchdogLease(this.db, input.askId)!
        if (expired.surfaceLockKey) {
          promoteQueuedSameSessionSurfaceLock(this.db, expired)
        }
        return expired
      })
      return { liveness, action: 'expired_safe_redispatch', allowRedispatch: true, lease }
    }
    if (liveness === 'live') {
      const lease = getWatchdogLease(this.db, input.askId)!
      if (input.supportsTurnInterrupt) {
        const target = input.interruptTarget ?? lease.targetChatId
        if (this.options.interruptTurn) {
          this.options.interruptTurn(target, input.askId)
        } else {
          interruptWorkerTurnAndNudge(
            this.db,
            target,
            () => {},
            () => INTERRUPT_UNAVAILABLE
          )
        }
        return { liveness, action: 'interrupted_live_turn', allowRedispatch: false, lease }
      }
      if (input.signalProcess) {
        await input.signalProcess()
        return { liveness, action: 'signaled_live_process', allowRedispatch: false, lease }
      }
      return { liveness, action: 'wait_hard_cap', allowRedispatch: false, lease }
    }
    const escalated = escalateUnverifiableSla(this.db, input.askId, now)
    return { liveness, action: 'escalated_frozen', allowRedispatch: false, lease: escalated }
  }
}
