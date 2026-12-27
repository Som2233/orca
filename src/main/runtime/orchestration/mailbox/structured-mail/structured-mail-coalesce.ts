import { scheduleMailRecheck, type MailDatabaseOwner } from './structured-mail-recheck'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** How long FYI-only mail waits before it starts an idle chat, so a burst lands in one turn. */
export const STRUCTURED_MAIL_COALESCE_MS = 2_000
/** Sliding window for coalescing background Track 3/4 anomalies and summaries (SRC-23). */
export const ANOMALY_SUMMARY_COALESCE_WINDOW_MS = 60_000

type CoalesceFields = Pick<
  MessageRow,
  'type' | 'priority' | 'thread_id' | 'reply_to' | 'from_handle'
>

export function isFyi(message: CoalesceFields): boolean {
  return (
    message.type === 'status' &&
    message.priority === 'normal' &&
    !message.thread_id &&
    !message.reply_to &&
    !message.from_handle.startsWith('orca:')
  )
}

/** Whether this mail may wait a moment before it starts an idle chat: only agent FYIs to a
 *  coordinator or bot. Anything that needs action (questions, reports, blockers, answers, Orca's own
 *  notices, a coordinator's steering of its worker) starts the chat at once. */
export function coalescesBeforeIdleStart(
  mailboxHandle: string,
  batch: readonly CoalesceFields[]
): boolean {
  return !mailboxHandle.startsWith('dispatch:') && batch.every(isFyi)
}

/** A working chat holds this mailbox's later mail behind its one waiting card and folds it: a
 *  coordinator's or bot's inbox, never a coordinator's steering of its worker. */
export function foldsWhileWorking(mailboxHandle: string): boolean {
  return !mailboxHandle.startsWith('dispatch:')
}

/** Unread mail of this mailbox after `after` (a sequence): whether any of it needs action, and the
 *  newest sequence seen. The inbox index seeks to `after`, so a wait reads each arrival once. */
function scanUnread(
  db: OrchestrationDb,
  mailboxHandle: string,
  after: number
): { action: boolean; through: number } {
  const row = db.db
    .prepare(
      `SELECT MAX(sequence) AS through,
              MAX(NOT (type = 'status' AND priority = 'normal' AND thread_id IS NULL
                AND reply_to IS NULL AND from_handle NOT LIKE 'orca:%')) AS action
         FROM messages
        WHERE to_handle = ? AND read = 0 AND sequence > ? AND delivered_at IS NULL`
    )
    .get(mailboxHandle, after)
  return {
    action: Number(row?.action ?? 0) === 1,
    through: Math.max(after, Number(row?.through ?? after))
  }
}

/** Per mailbox: FYI-only mail waiting for the rest of its burst, and the timer that ends the wait. */
export class StructuredMailBurstWait {
  /** `fired`: the window is over, so the next pass sends whatever is waiting. `through`: the newest
   *  unread sequence already known to need no action. */
  private readonly waiting = new Map<
    string,
    { fired: boolean; through: number; cancel: () => void }
  >()
  private readonly anomalyTimers = new Map<string, () => void>()
  readonly anomalyCoalescer: SlidingWindowMailCoalescer

  constructor(
    private readonly deps: {
      /** A send would start a turn now; false when unreadable. */
      idle: (sessionId: string) => Promise<boolean>
      redrive: (mailboxHandle: string) => void
      getDb?: MailDatabaseOwner
      anomalyWindowMs?: number
      onBackgroundSummariesFlushed?: (
        mailboxHandle: string,
        entries: readonly CoalescedBackgroundEntry[]
      ) => void
    }
  ) {
    this.anomalyCoalescer = new SlidingWindowMailCoalescer(deps.anomalyWindowMs)
  }

  /** A wait still holds: checked before a pass reads the mailbox's mail, so an arrival inside the
   *  window costs a read of that arrival alone. Mail that needs action, or the chat working, ends it. */
  async holding(db: OrchestrationDb, mailboxHandle: string, sessionId: string): Promise<boolean> {
    this.flushReadyBackgroundSummaries(mailboxHandle)
    const waiting = this.waiting.get(mailboxHandle)
    if (!waiting || waiting.fired) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, waiting.through)
    if (scan.action) {
      return false
    }
    waiting.through = scan.through
    return (
      (await this.deps.idle(sessionId).catch(() => false)) === true &&
      this.waiting.get(mailboxHandle) === waiting
    )
  }

  /** FYI-only mail to an idle chat waits a moment for the rest of its burst. Mail that needs action
   *  never waits, and takes the waiting mail with it. A wait `holding` let go ends here. */
  async waits(
    db: OrchestrationDb,
    mailboxHandle: string,
    sessionId: string,
    batch: readonly CoalesceFields[],
    /** The chat's state as the pass just read it, if it did. */
    idle?: boolean
  ): Promise<boolean> {
    if (this.waiting.has(mailboxHandle) || !coalescesBeforeIdleStart(mailboxHandle, batch)) {
      this.end(mailboxHandle)
      return false
    }
    // The chat first: a working chat never waits, so it never pays for the scan.
    if ((idle ?? (await this.deps.idle(sessionId).catch(() => false))) !== true) {
      return false
    }
    const scan = scanUnread(db, mailboxHandle, 0)
    if (scan.action) {
      return false
    }
    const cancel = scheduleMailRecheck(
      STRUCTURED_MAIL_COALESCE_MS,
      () => {
        entry.fired = true
        this.deps.redrive(mailboxHandle)
      },
      () => this.end(mailboxHandle),
      this.deps.getDb ?? (() => db)
    )
    if (!cancel) {
      return false
    }
    const entry = { fired: false, through: scan.through, cancel }
    this.waiting.set(mailboxHandle, entry)
    this.anomalyCoalescer.add(mailboxHandle, {
      id: `${mailboxHandle}:${scan.through}`,
      kind: 'summary',
      summary: `coalesced_${batch.length}_fyi`,
      createdAt: Date.now()
    })
    this.scheduleAnomalyFlush(db, mailboxHandle)
    return true
  }

  private scheduleAnomalyFlush(db: OrchestrationDb, mailboxHandle: string): void {
    this.cancelAnomalyTimer(mailboxHandle)
    const windowMs = this.deps.anomalyWindowMs ?? ANOMALY_SUMMARY_COALESCE_WINDOW_MS
    const cancel = scheduleMailRecheck(
      windowMs,
      () => {
        this.anomalyTimers.delete(mailboxHandle)
        const flushed = this.flushReadyBackgroundSummaries(mailboxHandle)
        if (flushed && flushed.length > 0) {
          this.deps.onBackgroundSummariesFlushed?.(mailboxHandle, flushed)
          this.deps.redrive(mailboxHandle)
        }
      },
      () => this.cancelAnomalyTimer(mailboxHandle),
      this.deps.getDb ?? (() => db)
    )
    if (cancel) {
      this.anomalyTimers.set(mailboxHandle, cancel)
    }
  }

  private cancelAnomalyTimer(mailboxHandle: string): void {
    const cancel = this.anomalyTimers.get(mailboxHandle)
    if (cancel) {
      cancel()
      this.anomalyTimers.delete(mailboxHandle)
    }
  }

  flushReadyBackgroundSummaries(mailboxHandle: string, nowMs = Date.now()) {
    const flushed = this.anomalyCoalescer.flushReady(mailboxHandle, nowMs)
    if (flushed) {
      this.cancelAnomalyTimer(mailboxHandle)
    }
    return flushed
  }

  end(mailboxHandle: string): void {
    const waiting = this.waiting.get(mailboxHandle)
    if (waiting) {
      waiting.cancel()
      this.waiting.delete(mailboxHandle)
    }
    this.flushReadyBackgroundSummaries(mailboxHandle)
  }

  dispose(): void {
    for (const waiting of this.waiting.values()) {
      waiting.cancel()
    }
    this.waiting.clear()
    for (const cancel of this.anomalyTimers.values()) {
      cancel()
    }
    this.anomalyTimers.clear()
    this.anomalyCoalescer.clear()
  }
}

export type CoalescedBackgroundEntry = {
  id: string
  kind: 'anomaly' | 'summary'
  summary: string
  createdAt: number
}

/** 60-second sliding-window coalescer for background anomalies and summaries (SRC-23). */
export class SlidingWindowMailCoalescer {
  private readonly buckets = new Map<
    string,
    { entries: CoalescedBackgroundEntry[]; lastAddedAt: number }
  >()

  constructor(private readonly windowMs = ANOMALY_SUMMARY_COALESCE_WINDOW_MS) {}

  add(mailboxKey: string, entry: CoalescedBackgroundEntry): number {
    const existing = this.buckets.get(mailboxKey)
    if (existing) {
      existing.entries.push(entry)
      existing.lastAddedAt = entry.createdAt
      return existing.entries.length
    }
    this.buckets.set(mailboxKey, { entries: [entry], lastAddedAt: entry.createdAt })
    return 1
  }

  /** Flushes and returns coalesced entries once the sliding window has elapsed since the latest item. */
  flushReady(mailboxKey: string, nowMs: number): CoalescedBackgroundEntry[] | null {
    const bucket = this.buckets.get(mailboxKey)
    if (!bucket || nowMs - bucket.lastAddedAt < this.windowMs) {
      return null
    }
    this.buckets.delete(mailboxKey)
    return bucket.entries
  }

  pendingCount(mailboxKey: string): number {
    return this.buckets.get(mailboxKey)?.entries.length ?? 0
  }

  totalPendingCount(): number {
    let total = 0
    for (const bucket of this.buckets.values()) {
      total += bucket.entries.length
    }
    return total
  }

  clear(): void {
    this.buckets.clear()
  }
}
