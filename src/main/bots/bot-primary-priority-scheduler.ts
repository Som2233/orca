// Dual-queue priority scheduler for Primary Bot inbox (SRC-20).
// Verified Owner messages jump ahead of background mail/receipts without abusing quota-only holds.
import type { AgentSessionCapabilities } from '../../shared/agent-session/capabilities/agent-session-capabilities'

export type PrimaryInboxPriority = 'owner' | 'background'
export type PrimaryDeliveryMode = 'inject' | 'queue'

export type PrimaryInboxEnqueueOptions<T> = {
  sessionId: string
  priority: PrimaryInboxPriority
  /** Passively read from AgentSessionCapabilities; never filters by agent brand or tier. */
  capabilities?: Pick<AgentSessionCapabilities, 'steering'> | null
  /** Whether a turn is actively running in this session right now. */
  isTurnRunning?: boolean
  /** Mid-turn interrupt is triggered ONLY on explicit Owner emergency stop. */
  emergencyStop?: boolean
  interruptTurn?: (sessionId: string) => Promise<void>
  run: (deliveryMode: PrimaryDeliveryMode) => Promise<T>
}

type PendingEntry = {
  priority: PrimaryInboxPriority
  deliveryMode: PrimaryDeliveryMode
  execute: () => Promise<void>
}

type SessionQueueState = {
  owner: PendingEntry[]
  background: PendingEntry[]
  draining: boolean
}

/** Passively selects smooth injection when the default agent declares `steering === 'inject'`, else next-turn queue head. */
export function resolvePrimaryDeliveryMode(
  priority: PrimaryInboxPriority,
  capabilities: Pick<AgentSessionCapabilities, 'steering'> | null | undefined,
  isTurnRunning: boolean
): PrimaryDeliveryMode {
  if (priority === 'owner' && isTurnRunning && capabilities?.steering === 'inject') {
    return 'inject'
  }
  return 'queue'
}

export class PrimaryInboxPriorityScheduler {
  private readonly queues = new Map<string, SessionQueueState>()

  getQueueDepth(sessionId: string): { owner: number; background: number } {
    const state = this.queues.get(sessionId)
    return {
      owner: state?.owner.length ?? 0,
      background: state?.background.length ?? 0
    }
  }

  clearSession(sessionId: string): void {
    this.queues.delete(sessionId)
  }

  async enqueue<T>(options: PrimaryInboxEnqueueOptions<T>): Promise<T> {
    const isTurnRunning = options.isTurnRunning === true
    const deliveryMode = resolvePrimaryDeliveryMode(
      options.priority,
      options.capabilities,
      isTurnRunning
    )

    // Mid-turn interrupt is strictly reserved for explicit Owner emergency stop.
    if (options.priority === 'owner' && options.emergencyStop === true && options.interruptTurn) {
      await options.interruptTurn(options.sessionId)
    }

    // Smooth injection bypasses the background queue when the agent supports steering === 'inject'.
    if (deliveryMode === 'inject') {
      return await options.run('inject')
    }

    return await new Promise<T>((resolve, reject) => {
      const state = this.getOrCreateState(options.sessionId)
      const entry: PendingEntry = {
        priority: options.priority,
        deliveryMode,
        execute: async () => {
          try {
            const value = await options.run(deliveryMode)
            resolve(value)
          } catch (error) {
            reject(error)
          }
        }
      }
      if (options.priority === 'owner') {
        state.owner.push(entry)
      } else {
        state.background.push(entry)
      }
      if (!state.draining) {
        void this.drain(options.sessionId, state)
      }
    })
  }

  private getOrCreateState(sessionId: string): SessionQueueState {
    let state = this.queues.get(sessionId)
    if (!state) {
      state = { owner: [], background: [], draining: false }
      this.queues.set(sessionId, state)
    }
    return state
  }

  private async drain(sessionId: string, state: SessionQueueState): Promise<void> {
    state.draining = true
    try {
      for (;;) {
        // Always drain verified Owner queue completely before any background mail/receipt.
        const next = state.owner.shift() ?? state.background.shift()
        if (!next) {
          break
        }
        await next.execute()
      }
    } finally {
      state.draining = false
      if (state.owner.length === 0 && state.background.length === 0) {
        this.queues.delete(sessionId)
      }
    }
  }
}

export const primaryInboxPriorityScheduler = new PrimaryInboxPriorityScheduler()

export function enqueueBackgroundSessionSend<T>(
  sessionId: string,
  run: () => Promise<T>
): Promise<T> {
  return primaryInboxPriorityScheduler.enqueue({ sessionId, priority: 'background', run })
}
