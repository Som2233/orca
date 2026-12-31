// Host-exclusive Outbox dispatcher with channel anchor lock, secret scanning, M3 token verification, L0/L1/L2 gating, and composing protection (SRC-24).
import { randomUUID } from 'node:crypto'
import type { OutboxSendIntent, OutboxSeverity } from '#shared/attention/outbox-gate-types'
import { containsSecretText, redactBotText } from '#shared/bots/bot-text-scan'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { consumeM3ApiOrUiStep } from '../runtime/rpc/dispatch/m3-capability-grant-store'
import {
  isGlobalUserComposingActive,
  onGlobalComposingStateChanged
} from './global-composing-focus-state'
import {
  claimQueuedOutboxIntents,
  isTargetChannelAnchored,
  persistOutboxIntent,
  updateOutboxIntentStatus
} from './host-outbox-intent-store'

export function isHostOutboxOnlyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.ORCA_HOST_OUTBOX_ONLY?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off'
}

export type SubmitOutboxSendIntentInput = {
  proposerSessionId: string
  targetChannelAnchor: string
  severity: OutboxSeverity
  renderedBody: string
  taintedExternal?: boolean
  m3GrantToken?: string | null
  dispatchId?: string | null
  targetBot?: string | null
  requiresM3Grant?: boolean
}

export type OutboxDeliveryAdapter = (intent: OutboxSendIntent) => Promise<void> | void

export type SubmitOutboxSendIntentDeps = {
  /** Extra anchored channels trusted by the host (e.g. verified owner DM anchor). */
  anchoredChannels?: ReadonlySet<string>
  deliver?: OutboxDeliveryAdapter
  isUserComposing?: () => boolean
  now?: () => number
}

export type SubmitOutboxSendIntentResult = {
  intent: OutboxSendIntent
  delivered: boolean
  deferredForComposing: boolean
  rejectedReason: string | null
}

/**
 * Evaluates and records a host-exclusive Outbox send intent:
 * 1. Channel anchor lock (rejects unknown/unanchored recipients)
 * 2. `looksSecret` / `containsSecretText` redaction gate (rejects leaked secrets)
 * 3. Optional/required `m3_grant_token` verification & consumption
 * 4. L0 (`suppressed_l0`) / L1 (`coalesced_l1`) / L2 gating & `user_composing` deferral
 */
export async function submitOutboxSendIntent(
  db: OrchestrationDb,
  input: SubmitOutboxSendIntentInput,
  deps: SubmitOutboxSendIntentDeps = {}
): Promise<SubmitOutboxSendIntentResult> {
  const now = (deps.now ?? Date.now)()
  const intentId = `out_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const baseIntent: OutboxSendIntent = {
    intentId,
    proposerSessionId: input.proposerSessionId,
    targetChannelAnchor: input.targetChannelAnchor,
    severity: input.severity,
    renderedBody: input.renderedBody,
    taintedExternal: input.taintedExternal === true,
    m3GrantToken: input.m3GrantToken ?? null,
    gateStatus: 'queued',
    createdAt: now,
    deliveredAt: null
  }

  if (containsSecretText(input.renderedBody)) {
    const redactedText = redactBotText(input.renderedBody).text
    const rejected: OutboxSendIntent = {
      ...baseIntent,
      renderedBody: redactedText,
      gateStatus: 'rejected_policy'
    }
    persistOutboxIntent(db, rejected)
    return {
      intent: rejected,
      delivered: false,
      deferredForComposing: false,
      rejectedReason: 'secret_detected'
    }
  }

  const anchored = isTargetChannelAnchored(db, input.targetChannelAnchor, deps.anchoredChannels)
  const hasM3Token = Boolean(input.m3GrantToken?.trim())
  if (!anchored && !hasM3Token) {
    const rejected: OutboxSendIntent = { ...baseIntent, gateStatus: 'rejected_policy' }
    persistOutboxIntent(db, rejected)
    return {
      intent: rejected,
      delivered: false,
      deferredForComposing: false,
      rejectedReason: 'unanchored_target_channel'
    }
  }

  if (input.requiresM3Grant && !hasM3Token) {
    const rejected: OutboxSendIntent = { ...baseIntent, gateStatus: 'rejected_policy' }
    persistOutboxIntent(db, rejected)
    return {
      intent: rejected,
      delivered: false,
      deferredForComposing: false,
      rejectedReason: 'm3_grant_required'
    }
  }

  if (hasM3Token) {
    try {
      consumeM3ApiOrUiStep(db, {
        grantToken: input.m3GrantToken!.trim(),
        dispatchId: input.dispatchId ?? '',
        targetBot: input.targetBot ?? '',
        canonicalParams: {
          targetChannelAnchor: input.targetChannelAnchor,
          renderedBody: input.renderedBody
        },
        now
      })
    } catch (error) {
      const rejected: OutboxSendIntent = { ...baseIntent, gateStatus: 'rejected_policy' }
      persistOutboxIntent(db, rejected)
      return {
        intent: rejected,
        delivered: false,
        deferredForComposing: false,
        rejectedReason: error instanceof OrchestrationError ? error.code : 'm3_grant_invalid'
      }
    }
  }

  if (input.severity === 'L0') {
    const suppressed: OutboxSendIntent = { ...baseIntent, gateStatus: 'suppressed_l0' }
    persistOutboxIntent(db, suppressed)
    return {
      intent: suppressed,
      delivered: false,
      deferredForComposing: false,
      rejectedReason: null
    }
  }

  if (input.severity === 'L1') {
    const coalesced: OutboxSendIntent = { ...baseIntent, gateStatus: 'coalesced_l1' }
    persistOutboxIntent(db, coalesced)
    return {
      intent: coalesced,
      delivered: false,
      deferredForComposing: false,
      rejectedReason: null
    }
  }

  const composing = deps.isUserComposing ? deps.isUserComposing() : isGlobalUserComposingActive(now)
  persistOutboxIntent(db, baseIntent)
  if (composing) {
    return {
      intent: baseIntent,
      delivered: false,
      deferredForComposing: true,
      rejectedReason: null
    }
  }

  if (deps.deliver) {
    await deps.deliver(baseIntent)
  }
  const delivered: OutboxSendIntent = { ...baseIntent, gateStatus: 'delivered', deliveredAt: now }
  updateOutboxIntentStatus(db, delivered.intentId, 'delivered', now)
  return { intent: delivered, delivered: true, deferredForComposing: false, rejectedReason: null }
}

/** Stateful host-side Outbox dispatcher that defers L2 delivery while user_composing is active and flushes when idle. */
export class HostOutboxDispatcher {
  private readonly stopComposingListener: () => void
  private inflightFlush: Promise<OutboxSendIntent[]> | null = null

  constructor(
    private readonly db: OrchestrationDb,
    private readonly deps: SubmitOutboxSendIntentDeps = {}
  ) {
    this.stopComposingListener = onGlobalComposingStateChanged((state) => {
      if (!state.active) {
        void this.flushQueuedIntents().catch(() => undefined)
      }
    })
  }

  submit(
    input: SubmitOutboxSendIntentInput,
    overrideDeps?: SubmitOutboxSendIntentDeps
  ): Promise<SubmitOutboxSendIntentResult> {
    const mergedDeps = overrideDeps ? { ...this.deps, ...overrideDeps } : this.deps
    return submitOutboxSendIntent(this.db, input, mergedDeps)
  }

  /** Executes the real delivery adapter for a locally owner-approved outbox intent. */
  async deliverApprovedIntent(intent: OutboxSendIntent): Promise<void> {
    if (this.deps.deliver) {
      await this.deps.deliver(intent)
    }
  }

  flushQueuedIntents(): Promise<OutboxSendIntent[]> {
    if (this.inflightFlush) {
      return this.inflightFlush
    }
    const run = this.runFlushQueuedIntents().finally(() => {
      if (this.inflightFlush === run) {
        this.inflightFlush = null
      }
    })
    this.inflightFlush = run
    return run
  }

  private async runFlushQueuedIntents(): Promise<OutboxSendIntent[]> {
    const now = (this.deps.now ?? Date.now)()
    const composing = this.deps.isUserComposing
      ? this.deps.isUserComposing()
      : isGlobalUserComposingActive(now)
    if (composing) {
      return []
    }
    const claimed = claimQueuedOutboxIntents(this.db, now)
    for (const intent of claimed) {
      if (this.deps.deliver) {
        await this.deps.deliver(intent)
      }
    }
    return claimed
  }

  dispose(): void {
    this.stopComposingListener()
  }
}
