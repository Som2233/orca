import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  CONTEXT_BUNDLE_ROLES,
  DREAMER_MODES,
  isValidMemoryScopeKey,
  MEMORY_NOTE_KINDS,
  MEMORY_TRUST_LEVELS,
  WORKFLOW_ASSET_STATUSES
} from './three-domain-memory-types'

export const MemoryNoteKindSchema = lazyZodSchema(() => z.enum(MEMORY_NOTE_KINDS))
export const MemoryTrustLevelSchema = lazyZodSchema(() => z.enum(MEMORY_TRUST_LEVELS))
export const ContextBundleRoleSchema = lazyZodSchema(() => z.enum(CONTEXT_BUNDLE_ROLES))
export const WorkflowAssetStatusSchema = lazyZodSchema(() => z.enum(WORKFLOW_ASSET_STATUSES))
export const DreamerModeSchema = lazyZodSchema(() => z.enum(DREAMER_MODES))

export const MemoryScopeKeySchema = lazyZodSchema(() =>
  z.string().trim().min(1).max(128).refine(isValidMemoryScopeKey, 'Invalid memory scope key')
)

const BoundedTagSchema = lazyZodSchema(() => z.string().trim().min(1).max(128))

export const MemoryNoteSchema = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema,
    kind: MemoryNoteKindSchema,
    source: z.array(BoundedTagSchema).max(32),
    trust: MemoryTrustLevelSchema,
    pinned: z.boolean(),
    expires: z.string().trim().min(1).max(64).optional(),
    roles: z.array(BoundedTagSchema).max(32).optional(),
    body: z.string().trim().min(1).max(16_000)
  })
)

export const ContextBundleSchema = lazyZodSchema(() =>
  z.strictObject({
    roleView: ContextBundleRoleSchema,
    scopeKey: MemoryScopeKeySchema.nullable(),
    scopeRedlines: z.string().nullable(),
    scopeOverview: z.string().nullable().optional(),
    wikiPointers: z.array(z.string().trim().min(1).max(512)).max(64),
    sharedWorkflowIndex: z.string().nullable(),
    deltaDiff: z.string().nullable().optional(),
    scopeContent: z.string().nullable(),
    sharedIndexContent: z.string().nullable(),
    fingerprints: z.strictObject({
      scope: z.string(),
      sharedIndex: z.string()
    }),
    assembledAt: z.string().min(1),
    estimatedTokens: z.number().int().nonnegative(),
    truncated: z.boolean()
  })
)

export const DreamReportSchema = lazyZodSchema(() =>
  z.strictObject({
    batchId: BoundedTagSchema,
    mode: DreamerModeSchema,
    stats: z.strictObject({
      processed: z.number().int().nonnegative(),
      merged: z.number().int().nonnegative(),
      dropped: z.number().int().nonnegative(),
      byScope: z.record(z.string(), z.number().int().nonnegative())
    }),
    capacityWatermarks: z.strictObject({
      scopes: z.record(
        z.string(),
        z.strictObject({
          indexLines: z.number().int().nonnegative(),
          wikiPages: z.number().int().nonnegative()
        })
      ),
      sharedIndexLines: z.number().int().nonnegative()
    }),
    drops: z.array(
      z.strictObject({
        noteFile: z.string().min(1).max(512),
        reason: z.string().min(1).max(1024)
      })
    ),
    workflowTransitions: z.array(
      z.strictObject({
        slug: BoundedTagSchema,
        from: WorkflowAssetStatusSchema,
        to: WorkflowAssetStatusSchema,
        success: z.number().int().nonnegative(),
        fail: z.number().int().nonnegative()
      })
    ),
    needsYouItems: z.array(
      z.strictObject({
        kind: z.enum([
          'pinned_change',
          'external_promotion',
          'skill_script_promotion',
          'soul_suggestion'
        ]),
        summary: z.string().min(1).max(1024),
        ref: z.string().min(1).max(512).optional()
      })
    )
  })
)

export const WorkflowAssetSchema = lazyZodSchema(() =>
  z.strictObject({
    slug: BoundedTagSchema,
    status: WorkflowAssetStatusSchema,
    trigger: z.string().trim().min(1).max(512),
    roles: z.array(BoundedTagSchema).max(32),
    projects: z.array(BoundedTagSchema).max(64),
    stepsMd: z.string().min(1).max(32_000),
    step1CheckScript: z.string().max(16_000).optional(),
    evidence: z.array(BoundedTagSchema).max(64),
    distinctItems: z.number().int().nonnegative(),
    success: z.number().int().nonnegative(),
    fail: z.number().int().nonnegative(),
    lastUsed: z.string().trim().min(1).max(64).optional()
  })
)

export const MemoryHitSchema = lazyZodSchema(() =>
  z.strictObject({
    ts: z.string().min(1).max(64),
    path: z.string().min(1).max(512),
    scope: MemoryScopeKeySchema,
    runId: BoundedTagSchema.optional(),
    actor: BoundedTagSchema,
    used: z.boolean()
  })
)
