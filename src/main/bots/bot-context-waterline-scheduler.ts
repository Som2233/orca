// Live idle/maintenance scheduler driving ContextWaterlineGuard serial /clear lineage rotation (SRC-21).
import { randomUUID } from 'node:crypto'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { ConversationCommandParams } from '../native-chat/agent-session-wire/operations/structured-conversation-command'
import type { StructuredAgentSessionCaller } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  PRIMARY_IDLE_ROTATION_MS,
  rotatePrimaryViaClearLineage,
  type ClearLineageRotationOutcome,
  type ContextWaterlineGuard
} from './bot-context-waterline-guard'
import { estimateCjkSafeContextUsage } from './bot-context-situation-block'
import {
  buildPrimaryContextStatus,
  capturePrimaryRotationSummary,
  type PrimaryContextRotationSummary,
  type PrimaryContextStatusSnapshot
} from './bot-context-waterline-status'

export type { PrimaryContextRotationSummary, PrimaryContextStatusSnapshot }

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
  getFrozenPrefix?: (sessionId: string) => string
  onRotated?: (seedText: string, childSessionId: string) => void
  getHost?: () => WaterlineClearHostHandle | null
  idleDelayMs?: number
}

/** Extracts assistant reply text from a turn's journal rows for live waterline token tracking (M-04). */
export function extractAssistantTurnText(rows: Pick<TurnEndedRows, 'items'>): string {
  const parts: string[] = []
  for (const item of rows.items) {
    if (item.body.kind !== 'message' || item.body.role !== 'assistant') {
      continue
    }
    for (const block of item.body.blocks) {
      if (block.type === 'text' && block.text.trim()) {
        parts.push(block.text)
      }
    }
  }
  return parts.join('\n')
}

export class PrimaryContextWaterlineScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly recordedTurns = new Set<string>()
  private readonly lastRotations = new Map<string, PrimaryContextRotationSummary>()
  private disposed = false

  constructor(private readonly deps: PrimaryContextWaterlineSchedulerDeps) {
    registerPrimaryContextWaterlineScheduler(deps.getDb(), this)
  }

  getContextStatus(sessionId: string): PrimaryContextStatusSnapshot {
    const host = this.deps.getHost ? this.deps.getHost() : getStructuredAgentSessionHost()
    const record = host?.deps.store.getRecord(sessionId)
    const supportsCompact = record
      ? Boolean(host?.deps.agents.capabilities(record.provider)?.compact)
      : true
    const rootSessionId = this.deps.resolveCanonicalSessionId(sessionId)
    return buildPrimaryContextStatus({
      guard: this.deps.guard,
      db: this.deps.getDb(),
      sessionId,
      rootSessionId,
      supportsCompact,
      autoOrganizeEnabled: !this.disposed,
      lastRotationSummary:
        this.lastRotations.get(rootSessionId) ?? this.lastRotations.get(sessionId) ?? null
    })
  }

  async forceRotateSession(
    sessionId: string,
    nowMs = Date.now()
  ): Promise<ClearLineageRotationOutcome & { summary?: PrimaryContextRotationSummary }> {
    if (this.disposed) {
      return { rotated: false, abortedReason: 'scheduler_disposed' }
    }
    if (!this.deps.isPrimarySession(sessionId)) {
      return { rotated: false, abortedReason: 'not_primary_session' }
    }
    const host = this.deps.getHost ? this.deps.getHost() : getStructuredAgentSessionHost()
    const record = host?.deps.store.getRecord(sessionId)
    if (!host || !record) {
      return { rotated: false, abortedReason: 'session_host_unavailable' }
    }
    const db = this.deps.getDb()
    const metrics = this.deps.guard.getMetrics(sessionId)
    const startGen = metrics?.wakeupGeneration ?? 0
    const summary = capturePrimaryRotationSummary(this.deps.guard, sessionId, db, nowMs)
    const outcome = await rotatePrimaryViaClearLineage({
      sessionId,
      db,
      frozenPrefix: this.deps.getFrozenPrefix?.(sessionId) ?? '',
      recentHumanTurns: metrics?.recentHumanTurns ?? [],
      resolveCanonicalSessionId: this.deps.resolveCanonicalSessionId,
      hasConcurrentWakeup: () =>
        (this.deps.guard.getMetrics(sessionId)?.wakeupGeneration ?? startGen) !== startGen,
      onSeedPrepared: this.deps.onRotated,
      executeSerialClear: async (targetSessionId) => {
        const res = await host.conversationCommand(
          { callerKey: 'harness:context-waterline', clientKind: 'runtime' },
          {
            envelope: {
              sessionId: targetSessionId,
              clientOperationId: `waterline-manual-clear-${randomUUID()}`,
              expectedRuntimeFence: record.lease.runtimeFence,
              payloadFingerprint: 'conversation-command:clear'
            },
            command: 'clear',
            shouldAbortIdleClear: () =>
              (this.deps.guard.getMetrics(targetSessionId)?.wakeupGeneration ?? startGen) !==
              startGen
          }
        )
        return res.ok
          ? { ok: true, replacementSessionId: targetSessionId }
          : { ok: false, refusalReason: res.refusal.message }
      }
    })
    if (outcome.rotated) {
      this.cancelTimer(sessionId)
      this.deps.guard.resetAfterClear(
        sessionId,
        outcome.childSessionId,
        estimateCjkSafeContextUsage(outcome.seedText)
      )
      this.lastRotations.set(outcome.rootSessionId, summary)
      this.lastRotations.set(outcome.childSessionId, summary)
      return { ...outcome, summary }
    }
    return outcome
  }

  /** Records live assistant output tokens once per `(sessionId, turnId)` and arms idle rotation check (M-04). */
  recordTurnAssistantOutput(
    sessionId: string,
    turnId: string,
    readItems: (since: number | null) => Promise<TurnEndedRows>
  ): void {
    if (this.disposed || !this.deps.isPrimarySession(sessionId)) {
      return
    }
    const key = `${sessionId}:${turnId}`
    if (this.recordedTurns.has(key)) {
      return
    }
    if (this.recordedTurns.size >= 500) {
      const oldest = this.recordedTurns.values().next().value
      if (oldest !== undefined) {
        this.recordedTurns.delete(oldest)
      }
    }
    this.recordedTurns.add(key)
    void readItems(null)
      .then((rows) => {
        const text = extractAssistantTurnText(rows)
        if (text) {
          this.deps.guard.recordAssistantOutput(sessionId, text)
        }
        this.scheduleIdleCheck(sessionId)
      })
      .catch(() => undefined)
  }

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
    const db = this.deps.getDb()
    const summary = capturePrimaryRotationSummary(
      this.deps.guard,
      sessionId,
      db,
      nowMs ?? Date.now()
    )
    const outcome = await this.deps.guard.evaluateAndMaybeRotate({
      sessionId,
      db,
      supportsCompact,
      frozenPrefix: this.deps.getFrozenPrefix?.(sessionId) ?? '',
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
    if (outcome.rotated) {
      this.lastRotations.set(outcome.rootSessionId, summary)
      this.lastRotations.set(outcome.childSessionId, summary)
    }
    return outcome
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
    registerPrimaryContextWaterlineScheduler(this.deps.getDb(), null)
    for (const handle of this.timers.values()) {
      clearTimeout(handle)
    }
    this.timers.clear()
  }
}

const schedulersByDb = new WeakMap<OrchestrationDb, PrimaryContextWaterlineScheduler>()

export function registerPrimaryContextWaterlineScheduler(
  db: OrchestrationDb,
  scheduler: PrimaryContextWaterlineScheduler | null
): void {
  if (scheduler) {
    schedulersByDb.set(db, scheduler)
  } else {
    schedulersByDb.delete(db)
  }
}

export function getPrimaryContextWaterlineScheduler(
  db: OrchestrationDb
): PrimaryContextWaterlineScheduler | null {
  return schedulersByDb.get(db) ?? null
}
