// Constants, SLA tier override resolution, and contract types for CrossBotAskWatchdog (SRC-17).
import type { BotCapabilitySlaTier } from '#shared/bot-capabilities/bot-capabilities-types'
import type { MountPathValidationOptions } from '../../../../bot-capabilities/mount-path-policy'
import {
  SLA_TIER_DEADLINE_MS,
  type WatchdogLeaseRecord
} from '../../../../bots/execution-surface-provisioner'

export const WATCHDOG_LEASE_TTL_MS = 3 * 60 * 1000
export const WATCHDOG_CONSECUTIVE_FAILURE_THRESHOLD = 3
export const WATCHDOG_STALL_TOOL_STEPS_THRESHOLD = 12

export type HostActivitySource = 'tool_hook' | 'structured_stream' | 'rpc_call' | 'pty_output'
export type WatchdogLivenessState = 'exited' | 'live' | 'unverifiable'

/** Resolves effective SLA deadline honoring manifest/bundle slaOverrideMs over the 4 default tiers. */
export function resolveEffectiveSlaMs(input: {
  slaTier: BotCapabilitySlaTier
  manifestSlaOverrideMs?: number | null
  bundleSlaOverrideMs?: number | null
}): number {
  if (typeof input.manifestSlaOverrideMs === 'number' && input.manifestSlaOverrideMs > 0) {
    return input.manifestSlaOverrideMs
  }
  if (typeof input.bundleSlaOverrideMs === 'number' && input.bundleSlaOverrideMs > 0) {
    return input.bundleSlaOverrideMs
  }
  return SLA_TIER_DEADLINE_MS[input.slaTier]
}

export type RecordCommandFailureInput = {
  askId: string
  commandKey: string
  workspaceDiffFingerprint: string
  supportsTurnInterrupt?: boolean
  interruptTarget?: string
  scopeKey?: string
  memoryRoot?: string
  now?: number
}

export type CommandFailureOutcome = {
  lease: WatchdogLeaseRecord
  diffChangedReset: boolean
  consecutiveSameCmdFailures: number
  toolStepsSinceProgress: number
  interrupted: boolean
  interruptStrategy: 'none' | 'worker_turn_interrupt' | 'process_signal' | 'escalated'
}

export type EvaluateSlaDeadlineInput = {
  askId: string
  probeLiveness: () => WatchdogLivenessState | Promise<WatchdogLivenessState>
  supportsTurnInterrupt?: boolean
  interruptTarget?: string
  signalProcess?: () => void | Promise<void>
  now?: number
}

export type EvaluateSlaDeadlineResult = {
  liveness: WatchdogLivenessState
  action:
    | 'expired_safe_redispatch'
    | 'interrupted_live_turn'
    | 'signaled_live_process'
    | 'wait_hard_cap'
    | 'escalated_frozen'
    | 'ignored_inactive_lease'
  allowRedispatch: boolean
  lease: WatchdogLeaseRecord
}

export type CrossBotAskWatchdogOptions = {
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void
  interruptTurn?: (target: string, askId: string) => void
  fallbackSignalProcess?: (askId: string) => void
  memoryRoot?: string
  pathOptions?: MountPathValidationOptions
}

export function isActiveWatchdogLeaseState(state: unknown): boolean {
  return state === 'active' || state === 'nudged'
}

export function computeCommandFailureTransition(input: {
  prevDiff: string | null
  prevCommand: string | undefined
  commandKey: string
  workspaceDiffFingerprint: string
  consecutiveFailures: number
  toolSteps: number
}): {
  diffChanged: boolean
  nextConsecutive: number
  nextSteps: number
  shouldInterrupt: boolean
} {
  const diffChanged = input.prevDiff !== null && input.prevDiff !== input.workspaceDiffFingerprint
  const sameCommand = input.prevCommand === undefined || input.prevCommand === input.commandKey
  const nextConsecutive = diffChanged
    ? 1
    : input.prevDiff === null || !sameCommand
      ? 1
      : input.consecutiveFailures + 1
  const nextSteps = diffChanged ? 0 : input.toolSteps + 1
  const shouldInterrupt =
    !diffChanged &&
    (nextConsecutive >= WATCHDOG_CONSECUTIVE_FAILURE_THRESHOLD ||
      nextSteps >= WATCHDOG_STALL_TOOL_STEPS_THRESHOLD)
  return { diffChanged, nextConsecutive, nextSteps, shouldInterrupt }
}
