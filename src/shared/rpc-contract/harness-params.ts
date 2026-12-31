// RPC parameter schemas for harness security approvals, host outbox, and composing focus state (SRC-24/25).
import * as z from 'zod'
import { GlobalComposingStateSchema, OutboxSeveritySchema } from '../attention/outbox-gate-types'
import { ProgramLifecyclePhaseSchema } from '../programs/standing-program-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/

export const HarnessApprovalsListParams = lazyZodSchema(() =>
  z
    .strictObject({
      status: z.enum(['pending', 'approved', 'rejected', 'expired']).optional(),
      originSessionId: z.string().trim().min(1).max(256).optional(),
      includeChatless: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional()
    })
    .optional()
)

export const HarnessApprovalsDecideParams = lazyZodSchema(() =>
  z.strictObject({
    approvalId: z.string().trim().min(1).max(128),
    decision: z.enum(['approve', 'reject']),
    payloadDigest: z
      .string()
      .regex(SHA256_HEX_PATTERN, 'payloadDigest must be a 64-char sha256 hex'),
    note: z.string().max(2000).optional(),
    resumeTurnId: z.string().trim().min(1).max(256).optional()
  })
)

export const HarnessOutboxSubmitParams = lazyZodSchema(() =>
  z.strictObject({
    proposerSessionId: z.string().trim().min(1).max(256),
    targetChannelAnchor: z.string().trim().min(1).max(512),
    severity: OutboxSeveritySchema,
    renderedBody: z.string().max(64_000),
    taintedExternal: z.boolean().optional(),
    m3GrantToken: z.string().trim().min(1).max(256).nullable().optional(),
    dispatchId: z.string().trim().min(1).max(128).optional(),
    targetBot: z.string().trim().min(1).max(128).optional()
  })
)

export const HarnessAttentionReportComposingParams = GlobalComposingStateSchema

export const HarnessSupervisorSnapshotParams = lazyZodSchema(() => z.strictObject({}).optional())

export const HarnessDeliverablesListParams = lazyZodSchema(() =>
  z
    .strictObject({
      query: z.string().max(256).optional(),
      limit: z.number().int().min(1).max(500).optional()
    })
    .optional()
)

export const HarnessDeliverablesReadParams = lazyZodSchema(() =>
  z.strictObject({
    sha256: z.string().regex(SHA256_HEX_PATTERN, 'sha256 must be a 64-char sha256 hex'),
    fileName: z.string().trim().min(1).max(256),
    includePreview: z.boolean().optional()
  })
)

export const HarnessConsoleStatusParams = lazyZodSchema(() =>
  z
    .strictObject({
      primarySessionId: z.string().trim().min(1).max(256).optional()
    })
    .optional()
)

export const HarnessConsoleRotateContextParams = lazyZodSchema(() =>
  z.strictObject({
    sessionId: z.string().trim().min(1).max(256)
  })
)

export const HarnessInboxSnapshotParams = lazyZodSchema(() => z.strictObject({}).optional())

export const HarnessOutboxResolveParams = lazyZodSchema(() =>
  z.strictObject({
    intentId: z.string().trim().min(1).max(128),
    action: z.enum(['approve_send', 'redact_and_resubmit', 'discard']),
    sanitizedBody: z.string().max(64_000).optional()
  })
)

export const HarnessProgramsListParams = lazyZodSchema(() =>
  z
    .strictObject({
      includeArchived: z.boolean().optional()
    })
    .optional()
)

export const HarnessProgramsTransitionPhaseParams = lazyZodSchema(() =>
  z.strictObject({
    programId: z.string().trim().min(1).max(128),
    nextPhase: ProgramLifecyclePhaseSchema
  })
)

export type HarnessApprovalsListInput = z.infer<typeof HarnessApprovalsListParams>
export type HarnessApprovalsDecideInput = z.infer<typeof HarnessApprovalsDecideParams>
export type HarnessOutboxSubmitInput = z.infer<typeof HarnessOutboxSubmitParams>
export type HarnessAttentionReportComposingInput = z.infer<
  typeof HarnessAttentionReportComposingParams
>
export type HarnessDeliverablesListInput = z.infer<typeof HarnessDeliverablesListParams>
export type HarnessDeliverablesReadInput = z.infer<typeof HarnessDeliverablesReadParams>
export type HarnessConsoleStatusInput = z.infer<typeof HarnessConsoleStatusParams>
export type HarnessConsoleRotateContextInput = z.infer<typeof HarnessConsoleRotateContextParams>
export type HarnessInboxSnapshotInput = z.infer<typeof HarnessInboxSnapshotParams>
export type HarnessOutboxResolveInput = z.infer<typeof HarnessOutboxResolveParams>
export type HarnessProgramsListInput = z.infer<typeof HarnessProgramsListParams>
export type HarnessProgramsTransitionPhaseInput = z.infer<
  typeof HarnessProgramsTransitionPhaseParams
>
