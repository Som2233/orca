// Live host liveness probing, turn interruption, and workspace diff fingerprinting for CrossBotAskWatchdog (SRC-17/B-04).
import { execFile as nodeExecFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import {
  INTERRUPT_UNAVAILABLE,
  type SendInterruptStatus
} from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import {
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../../bots/execution-surface-provisioner'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatStatusInTurn } from '../../terminal-authority/release/worker-auto-release-activity'
import { interruptWorkerTurnAndNudge } from '../../../rpc/methods/orchestration/messaging/worker-turn-interrupt'
import type { WatchdogLivenessState } from './cross-bot-ask-watchdog-types'

export type StructuredHostProbeHandle = {
  hasSession: (sessionId: string) => boolean
  publishedWork: (sessionId: string) => { activeTurn?: { turnId?: string } | null } | undefined
  readStatusSummary: (sessionId: string) => { status?: string } | undefined
  currentWork?: unknown
  deps?: { store?: { getConversation?: (sessionId: string) => unknown } }
  mutations?: {
    supportsTurnInterrupt: (sessionId: string) => boolean
    interruptTurn: (
      sessionId: string,
      currentWork: unknown,
      turnId?: string
    ) => Promise<{ cancelled: boolean; turnId?: string }>
  }
}

export type RuntimeWatchdogProbeDeps = {
  hostOverride?: StructuredHostProbeHandle | null
  isTerminalAlive?: (paneKey: string) => boolean | null
  interruptTerminal?: (paneKey: string | null, nudge: () => void) => SendInterruptStatus
}

function stripSessionPrefix(target: string | null | undefined): string | null {
  const trimmed = target?.trim()
  if (!trimmed) {
    return null
  }
  return trimmed.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? trimmed.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : trimmed
}

/**
 * Probes real runtime liveness for a cross-bot lease via StructuredAgentSessionHost and optional
 * PTY liveness callback, distinguishing `live`, `exited`, and `unverifiable`.
 */
export function probeRuntimeLeaseLiveness(
  lease: Pick<WatchdogLeaseRecord, 'orcaSessionId' | 'targetChatId' | 'paneKey'>,
  deps: RuntimeWatchdogProbeDeps = {}
): WatchdogLivenessState {
  const sessionId = lease.orcaSessionId ?? stripSessionPrefix(lease.targetChatId)
  const host = deps.hostOverride === undefined ? getStructuredAgentSessionHost() : deps.hostOverride
  if (host && sessionId) {
    if (host.hasSession(sessionId)) {
      const published = host.publishedWork(sessionId)
      const status = host.readStatusSummary(sessionId)?.status
      if (published?.activeTurn || chatStatusInTurn(status)) {
        return 'live'
      }
      if (status === 'idle' || status === 'stopped' || status === 'closed' || status === 'error') {
        return 'exited'
      }
      return 'live'
    }
    if (host.deps?.store?.getConversation?.(sessionId)) {
      return 'exited'
    }
  }
  if (lease.paneKey && deps.isTerminalAlive) {
    const alive = deps.isTerminalAlive(lease.paneKey)
    if (alive === true) {
      return 'live'
    }
    if (alive === false) {
      return 'exited'
    }
  }
  return 'unverifiable'
}

/**
 * Issues a real live turn interrupt via StructuredAgentSessionHost (when supported by the default
 * configured Agent) or falls back to terminal/worker interrupt.
 */
export function interruptRuntimeLeaseTurn(
  db: OrchestrationDb,
  target: string,
  askId: string,
  deps: RuntimeWatchdogProbeDeps = {}
): boolean {
  const lease = getWatchdogLease(db, askId)
  const sessionId = lease?.orcaSessionId ?? stripSessionPrefix(target)
  if (deps.hostOverride !== undefined) {
    const override = deps.hostOverride
    if (
      override &&
      sessionId &&
      override.hasSession(sessionId) &&
      override.mutations?.supportsTurnInterrupt(sessionId)
    ) {
      const activeTurnId = override.publishedWork(sessionId)?.activeTurn?.turnId ?? undefined
      void override.mutations
        .interruptTurn(sessionId, override.currentWork, activeTurnId)
        .catch(() => {})
      return true
    }
  } else {
    const liveHost = getStructuredAgentSessionHost()
    if (
      liveHost &&
      sessionId &&
      liveHost.hasSession(sessionId) &&
      liveHost.mutations.supportsTurnInterrupt(sessionId)
    ) {
      const activeTurnId = liveHost.publishedWork(sessionId)?.activeTurn?.turnId ?? undefined
      void liveHost.mutations
        .interruptTurn(sessionId, liveHost.currentWork, activeTurnId)
        .catch(() => {})
      return true
    }
  }
  const status = interruptWorkerTurnAndNudge(
    db,
    target,
    () => {},
    (nudge) =>
      deps.interruptTerminal
        ? deps.interruptTerminal(lease?.paneKey ?? null, nudge)
        : INTERRUPT_UNAVAILABLE
  )
  return status !== INTERRUPT_UNAVAILABLE
}

function runGitCapture(cwd: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolvePromise) => {
    nodeExecFile(
      'git',
      ['-C', cwd, ...args],
      { shell: false, timeout: 8_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolvePromise(null)
          return
        }
        resolvePromise(String(stdout ?? ''))
      }
    )
  })
}

/** Computes a deterministic workspace diff fingerprint so TDD code edits reset the failure counter. */
export async function computeWorkspaceDiffFingerprint(cwd?: string | null): Promise<string> {
  const dir = cwd?.trim()
  if (!dir) {
    return 'no-workspace-cwd'
  }
  const [status, diff] = await Promise.all([
    runGitCapture(dir, ['status', '--porcelain']),
    runGitCapture(dir, ['diff', '--no-ext-diff'])
  ])
  if (status === null && diff === null) {
    return `non-git:${dir}`
  }
  return createHash('sha256')
    .update(status ?? '', 'utf8')
    .update('\0', 'utf8')
    .update(diff ?? '', 'utf8')
    .digest('hex')
    .slice(0, 24)
}
