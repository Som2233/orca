// Unified Inbox & Approval Hub backend RPC handlers (Module 2):
// Aggregates security_approval_requests, outbox_send_intents (pending_confirm/queued/intercepted),
// and quiet background records; enforces local high-assurance owner auth and real delivery on approval.
import type { OutboxGateStatus, OutboxSendIntent } from '#shared/attention/outbox-gate-types'
import { BOT_TEXT_LEFT_OUT, containsSecretText, redactBotText } from '#shared/bots/bot-text-scan'
import { sanitizeBotTaskText } from '#shared/bots/bot-natural-status'
import type { OutboxDeliveryAdapter } from '../../../../notifications/host-outbox-dispatcher'
import {
  getOutboxIntentById,
  LEGACY_SECRET_SENTINEL,
  stripRedactedOutboxLines,
  updateOutboxIntentStatus
} from '../../../../notifications/host-outbox-intent-store'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { getInstalledHostOutboxDispatcher } from '../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import {
  assertHighAssuranceApprovalCaller,
  listSecurityApprovalsRpc,
  type HighAssuranceCallerKind,
  type SecurityApprovalCallerContext,
  type SecurityApprovalListItem
} from './security-approval-caller-guard'

export type InboxOutboxItemKind = 'outbound_confirm' | 'security_interception'

export type InboxOutboxItem = {
  intentId: string
  kind: InboxOutboxItemKind
  proposerSessionId: string
  targetChannelAnchor: string
  severity: string
  /** Safe preview body — secrets are never returned raw. */
  previewBody: string
  privacyPassed: boolean
  canRedactAndResubmit: boolean
  interceptionReason: 'secret_detected' | 'unanchored_channel' | 'policy_blocked' | null
  gateStatus: string
  createdAt: number
  deliveredAt: number | null
}

export type InboxBackgroundRecord = {
  recordId: string
  sourceSessionId: string
  channelAnchor: string
  summary: string
  gateStatus: string
  createdAt: number
  deliveredAt: number | null
}

export type HarnessInboxSnapshot = {
  approvals: SecurityApprovalListItem[]
  outboxItems: InboxOutboxItem[]
  backgroundRecords: InboxBackgroundRecord[]
  pendingConfirmCount: number
}

export type ResolveOutboxIntentInput = {
  intentId: string
  action: 'approve_send' | 'redact_and_resubmit' | 'discard'
  sanitizedBody?: string
}

export type ResolveOutboxIntentResult = {
  intentId: string
  action: ResolveOutboxIntentInput['action']
  gateStatus: 'delivered' | 'pending_confirm' | 'suppressed_l0'
  decidedByCallerKind: HighAssuranceCallerKind
  resolvedAt: number
}

function hasRedactionMarker(renderedBody: string): boolean {
  return renderedBody.includes(LEGACY_SECRET_SENTINEL) || renderedBody.includes(BOT_TEXT_LEFT_OUT)
}

function deriveInterceptionReason(
  renderedBody: string,
  gateStatus: string
): InboxOutboxItem['interceptionReason'] {
  if (gateStatus !== 'rejected_policy') {
    return null
  }
  if (hasRedactionMarker(renderedBody) || containsSecretText(renderedBody)) {
    return 'secret_detected'
  }
  return 'policy_blocked'
}

function safeOutboxPreview(renderedBody: string): {
  preview: string
  privacyPassed: boolean
  canRedactAndResubmit: boolean
} {
  const cleaned = stripRedactedOutboxLines(renderedBody)
  const hasSecretOrMarker = hasRedactionMarker(renderedBody) || containsSecretText(renderedBody)
  const safeDisplay = containsSecretText(renderedBody)
    ? redactBotText(renderedBody).text
    : renderedBody
  return {
    preview: safeDisplay.slice(0, 400),
    privacyPassed: !hasSecretOrMarker && cleaned.length > 0,
    canRedactAndResubmit: cleaned.length > 0 && !containsSecretText(cleaned)
  }
}

/** Reads unified inbox entries strictly from SQLite: pending approvals, outbox confirms/interceptions, and quiet background completions. */
export function readHarnessInboxSnapshot(db: OrchestrationDb): HarnessInboxSnapshot {
  const approvals = listSecurityApprovalsRpc(db, {
    status: 'pending',
    includeChatless: true,
    limit: 100
  })

  const rawOutbox = db.db
    .prepare(
      `SELECT intent_id, proposer_session_id, target_channel_anchor, severity,
              rendered_body, gate_status, created_at, delivered_at
       FROM outbox_send_intents
       WHERE gate_status IN ('pending_confirm', 'queued', 'rejected_policy')
       ORDER BY created_at DESC
       LIMIT 60`
    )
    .all()

  const outboxItems: InboxOutboxItem[] = rawOutbox
    .map((row): InboxOutboxItem => {
      const gateStatus = String(row.gate_status ?? 'pending_confirm')
      const rawBody = String(row.rendered_body ?? '')
      const { preview, privacyPassed, canRedactAndResubmit } = safeOutboxPreview(rawBody)
      const isInterception = gateStatus === 'rejected_policy'
      return {
        intentId: String(row.intent_id ?? ''),
        kind: isInterception ? 'security_interception' : 'outbound_confirm',
        proposerSessionId: String(row.proposer_session_id ?? ''),
        targetChannelAnchor: String(row.target_channel_anchor ?? ''),
        severity: String(row.severity ?? 'L2'),
        previewBody: preview,
        privacyPassed: !isInterception && privacyPassed,
        canRedactAndResubmit: isInterception && canRedactAndResubmit,
        interceptionReason: deriveInterceptionReason(rawBody, gateStatus),
        gateStatus,
        createdAt: Number(row.created_at ?? 0),
        deliveredAt: typeof row.delivered_at === 'number' ? row.delivered_at : null
      }
    })
    .filter((item) => item.intentId.length > 0)

  const rawBackground = db.db
    .prepare(
      `SELECT intent_id, proposer_session_id, target_channel_anchor,
              rendered_body, gate_status, created_at, delivered_at
       FROM outbox_send_intents
       WHERE gate_status IN ('coalesced_l1', 'delivered')
       ORDER BY created_at DESC
       LIMIT 40`
    )
    .all()

  const backgroundRecords: InboxBackgroundRecord[] = rawBackground
    .map((row): InboxBackgroundRecord => {
      const rawBody = String(row.rendered_body ?? '')
      const safeBody = containsSecretText(rawBody) ? redactBotText(rawBody).text : rawBody
      const summary = sanitizeBotTaskText(safeBody, 140) ?? safeBody.slice(0, 140)
      return {
        recordId: String(row.intent_id ?? ''),
        sourceSessionId: String(row.proposer_session_id ?? ''),
        channelAnchor: String(row.target_channel_anchor ?? ''),
        summary,
        gateStatus: String(row.gate_status ?? 'coalesced_l1'),
        createdAt: Number(row.created_at ?? 0),
        deliveredAt: typeof row.delivered_at === 'number' ? row.delivered_at : null
      }
    })
    .filter((item) => item.recordId.length > 0)

  return {
    approvals,
    outboxItems,
    backgroundRecords,
    pendingConfirmCount: approvals.length + outboxItems.length
  }
}

const DISCARDABLE_STATUSES: readonly OutboxGateStatus[] = [
  'pending_confirm',
  'queued',
  'rejected_policy'
]
const APPROVABLE_STATUSES: readonly OutboxGateStatus[] = ['pending_confirm', 'queued']

/**
 * Resolves a pending or security-intercepted outbox send intent under strict high-assurance caller auth
 * (desktop or verified host_own_phone only — rejects external IM / agent bypasses).
 * Real delivery is invoked before transitioning to `delivered`; failed deliveries never fake success.
 */
export async function resolveOutboxIntentRpc(
  db: OrchestrationDb,
  params: ResolveOutboxIntentInput,
  context: SecurityApprovalCallerContext,
  options: { now?: () => number; deliver?: OutboxDeliveryAdapter } = {}
): Promise<ResolveOutboxIntentResult> {
  const decidedByCallerKind = assertHighAssuranceApprovalCaller(context)
  const now = (options.now ?? Date.now)()

  const intent = getOutboxIntentById(db, params.intentId)
  if (!intent) {
    throw new OrchestrationError(
      'outbox_intent_not_found',
      `Outbox intent ${params.intentId} was not found.`
    )
  }

  if (params.action === 'discard') {
    if (!DISCARDABLE_STATUSES.includes(intent.gateStatus)) {
      throw new OrchestrationError(
        'outbox_intent_already_resolved',
        `Outbox intent ${params.intentId} is already ${intent.gateStatus}.`
      )
    }
    const updated = updateOutboxIntentStatus(db, params.intentId, 'suppressed_l0', null, {
      expectedStatuses: DISCARDABLE_STATUSES
    })
    if (!updated) {
      throw new OrchestrationError(
        'outbox_intent_already_resolved',
        `Outbox intent ${params.intentId} was already resolved concurrently.`
      )
    }
    return {
      intentId: params.intentId,
      action: 'discard',
      gateStatus: 'suppressed_l0',
      decidedByCallerKind,
      resolvedAt: now
    }
  }

  if (params.action === 'redact_and_resubmit') {
    if (intent.gateStatus !== 'rejected_policy') {
      throw new OrchestrationError(
        'outbox_intent_invalid_state',
        `Only intercepted intents can be redacted and resubmitted (current: ${intent.gateStatus}).`
      )
    }
    const rawCandidate =
      typeof params.sanitizedBody === 'string' && params.sanitizedBody.trim().length > 0
        ? params.sanitizedBody.trim()
        : stripRedactedOutboxLines(intent.renderedBody)
    if (containsSecretText(rawCandidate) || hasRedactionMarker(rawCandidate)) {
      throw new OrchestrationError(
        'secret_still_detected',
        'Sensitive credentials are still detected after redaction.'
      )
    }
    if (rawCandidate.length === 0) {
      throw new OrchestrationError(
        'empty_after_redaction',
        'No sendable content remains after removing sensitive lines; discard this message instead.'
      )
    }
    const updated = updateOutboxIntentStatus(db, params.intentId, 'pending_confirm', null, {
      renderedBody: rawCandidate,
      expectedStatuses: ['rejected_policy']
    })
    if (!updated) {
      throw new OrchestrationError(
        'outbox_intent_already_resolved',
        `Outbox intent ${params.intentId} state changed concurrently.`
      )
    }
    return {
      intentId: params.intentId,
      action: 'redact_and_resubmit',
      gateStatus: 'pending_confirm',
      decidedByCallerKind,
      resolvedAt: now
    }
  }

  // approve_send
  if (!APPROVABLE_STATUSES.includes(intent.gateStatus)) {
    throw new OrchestrationError(
      'outbox_intent_invalid_state',
      `Outbox intent ${params.intentId} cannot be approved from state ${intent.gateStatus}.`
    )
  }
  if (
    hasRedactionMarker(intent.renderedBody) ||
    containsSecretText(intent.renderedBody) ||
    intent.renderedBody.trim().length === 0
  ) {
    throw new OrchestrationError(
      'secret_still_detected',
      'Cannot send an outbound message while sensitive content is still present.'
    )
  }

  // Execute the real delivery adapter BEFORE marking delivered in SQLite (no fake delivery).
  const deliverable: OutboxSendIntent = { ...intent, gateStatus: 'delivered', deliveredAt: now }
  if (options.deliver) {
    await options.deliver(deliverable)
  } else {
    const installed = getInstalledHostOutboxDispatcher(db)
    if (installed) {
      await installed.deliverApprovedIntent(deliverable)
    }
  }

  const marked = updateOutboxIntentStatus(db, params.intentId, 'delivered', now, {
    expectedStatuses: APPROVABLE_STATUSES
  })
  if (!marked) {
    throw new OrchestrationError(
      'outbox_intent_already_resolved',
      `Outbox intent ${params.intentId} was already delivered concurrently.`
    )
  }
  return {
    intentId: params.intentId,
    action: 'approve_send',
    gateStatus: 'delivered',
    decidedByCallerKind,
    resolvedAt: now
  }
}
