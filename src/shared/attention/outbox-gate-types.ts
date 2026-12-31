import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const OUTBOX_SEVERITIES = ['L0', 'L1', 'L2'] as const
export type OutboxSeverity = (typeof OUTBOX_SEVERITIES)[number]

export const OUTBOX_GATE_STATUSES = [
  'queued',
  'pending_confirm',
  'suppressed_l0',
  'coalesced_l1',
  'delivered',
  'rejected_policy'
] as const
export type OutboxGateStatus = (typeof OUTBOX_GATE_STATUSES)[number]

export type OutboxSendIntent = {
  intentId: string
  proposerSessionId: string
  targetChannelAnchor: string
  severity: OutboxSeverity
  renderedBody: string
  taintedExternal: boolean
  m3GrantToken?: string | null
  gateStatus: OutboxGateStatus
  createdAt: number
  deliveredAt?: number | null
}

export const GLOBAL_COMPOSING_SURFACES = [
  'chat_input',
  'document_editor',
  'terminal_pty',
  'browser_form'
] as const
export type GlobalComposingSurface = (typeof GLOBAL_COMPOSING_SURFACES)[number]

export type GlobalComposingState = {
  active: boolean
  surfaces: readonly GlobalComposingSurface[]
  lastKeystrokeAt: number | null
  updatedAt: number
}

export const OutboxSeveritySchema = lazyZodSchema(() => z.enum(OUTBOX_SEVERITIES))
export const OutboxGateStatusSchema = lazyZodSchema(() => z.enum(OUTBOX_GATE_STATUSES))

export const OutboxSendIntentSchema = lazyZodSchema(() =>
  z.strictObject({
    intentId: z.string().trim().min(1).max(128),
    proposerSessionId: z.string().trim().min(1).max(256),
    targetChannelAnchor: z.string().trim().min(1).max(512),
    severity: OutboxSeveritySchema,
    renderedBody: z.string().max(64_000),
    taintedExternal: z.boolean(),
    m3GrantToken: z.string().trim().min(1).max(256).nullable().optional(),
    gateStatus: OutboxGateStatusSchema,
    createdAt: z.number().int().nonnegative(),
    deliveredAt: z.number().int().nonnegative().nullable().optional()
  })
)

export const GlobalComposingStateSchema = lazyZodSchema(() =>
  z.strictObject({
    active: z.boolean(),
    surfaces: z.array(z.enum(GLOBAL_COMPOSING_SURFACES)).max(8),
    lastKeystrokeAt: z.number().int().nonnegative().nullable(),
    updatedAt: z.number().int().nonnegative()
  })
)
