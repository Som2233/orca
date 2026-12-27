// Live idle/maintenance scheduler driving ContextWaterlineGuard serial /clear lineage rotation (SRC-21).
import { randomUUID } from 'node:crypto'
import type { ConversationCommandParams } from '../native-chat/agent-session-wire/operations/structured-conversation-command'
import type { StructuredAgentSessionCaller } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  PRIMARY_IDLE_ROTATION_MS,
  type ClearLineageRotationOutcome,
  type ContextWaterlineGuard
} from './bot-context-waterline-guard'

export type WaterlineClearHostHandle = {
  deps: {
    store: {
      getRecord: (
        sessionId: string
      ) =>
        | { provider: string; lease: { runtimeFence: number }; location?: { workspaceId?: string } }
        | undefined
    }
    agents: {
      capabilities: (agent: string) => { compact?: boolean } | undefined
    }
  }
  conversationCommand: (
    caller: StructuredAgentSessionCaller,
    params: ConversationCommandParams
  ) => Promise<{ ok: true } | { ok: false; refusal: { message: string } }>
}

export type PrimaryContextWaterlineSchedulerDeps = {
  guard: ContextWaterlineGuard
  getDb: () => OrchestrationDb
  isPrimarySession: (sessionId: string) => boolean
  resolveCanonicalSessionId: (sessionId: string) => string
  onRotated?: (seedText: string, childSessionId: string) => void
  getHost?: () => WaterlineClearHostHandle | null
  idleDelayMs?: number
}

export class PrimaryContextWaterlineScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private disposed = false

  constructor(private readonly deps: PrimaryContextWaterlineSchedulerDeps) {}

  scheduleIdleCheck(sessionId: string): void {
    if (this.disposed || !this.deps.isPrimarySession(sessionId)) {
      return
    }
    this.cancelTimer(sessionId)
    const delayMs = this.deps.idleDelayMs ?? PRIMARY_IDLE_ROTATION_MS
    const handle = setTimeout(() => {
      this.timers.delete(sessionId)
      if (!this.disposed) {
        void this.evaluateSession(sessionId).catch(() => undefined)
      }
    }, delayMs)
    handle.unref?.()
    this.timers.set(sessionId, handle)
  }

  async evaluateSession(sessionId: string, nowMs?: number): Promise<ClearLineageRotationOutcome> {
    if (this.disposed) {
      return { rotated: false, abortedReason: 'scheduler_disposed' }
    }
    if (!this.deps.isPrimarySession(sessionId)) {
      return { rotated: false, abortedReason: 'not_primary_track1_session' }
    }
    const host = this.deps.getHost ? this.deps.getHost() : getStructuredAgentSessionHost()
    const record = host?.deps.store.getRecord(sessionId)
    if (!host || !record) {
      return { rotated: false, abortedReason: 'session_host_unavailable' }
    }
    const supportsCompact = Boolean(host.deps.agents.capabilities(record.provider)?.compact)
    const startGen = this.deps.guard.getMetrics(sessionId)?.wakeupGeneration ?? 0
    return this.deps.guard.evaluateAndMaybeRotate({
      sessionId,
      db: this.deps.getDb(),
      supportsCompact,
      frozenPrefix: '',
      resolveCanonicalSessionId: this.deps.resolveCanonicalSessionId,
      nowMs,
      onSeedPrepared: this.deps.onRotated,
      executeSerialClear: async (targetSessionId) => {
        const res = await host.conversationCommand(
          { callerKey: 'harness:context-waterline', clientKind: 'runtime' },
          {
            envelope: {
              sessionId: targetSessionId,
              clientOperationId: `waterline-clear-${randomUUID()}`,
              expectedRuntimeFence: record.lease.runtimeFence,
              payloadFingerprint: 'conversation-command:clear'
            },
            command: 'clear',
            shouldAbortIdleClear: () =>
              (this.deps.guard.getMetrics(targetSessionId)?.wakeupGeneration ?? startGen) !==
              startGen
          }
        )
        if (!res.ok) {
          return { ok: false, refusalReason: res.refusal.message }
        }
        return { ok: true, replacementSessionId: targetSessionId }
      }
    })
  }

  cancelTimer(sessionId: string): void {
    const existing = this.timers.get(sessionId)
    if (existing) {
      clearTimeout(existing)
      this.timers.delete(sessionId)
    }
  }

  pendingCount(): number {
    return this.timers.size
  }

  dispose(): void {
    this.disposed = true
    for (const handle of this.timers.values()) {
      clearTimeout(handle)
    }
    this.timers.clear()
  }
}
