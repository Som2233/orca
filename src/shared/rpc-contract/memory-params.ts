import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  DreamerModeSchema,
  MemoryNoteKindSchema,
  MemoryScopeKeySchema,
  MemoryTrustLevelSchema
} from '../memory/three-domain-memory-types'
import { OptionalString } from './rpc-param-primitives'

const BoundedRelativePageSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine(
      (value) =>
        !value.startsWith('/') &&
        !value.startsWith('\\') &&
        !/^[A-Za-z]:/.test(value) &&
        !value.includes('..') &&
        !value.includes('\0'),
      'Page path must be a safe relative path without traversal'
    )
)

const BoundedTagSchema = lazyZodSchema(() => z.string().trim().min(1).max(128))

export const MemoryShowParams = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema,
    page: BoundedRelativePageSchema.optional(),
    callerSessionId: OptionalString
  })
)

export const MemorySearchParams = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema,
    query: z.string().trim().min(1).max(256),
    includeShared: z.boolean().optional(),
    maxMatches: z.number().int().min(1).max(200).optional(),
    callerSessionId: OptionalString
  })
)

export const MemoryNoteParams = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema,
    kind: MemoryNoteKindSchema,
    body: z.string().trim().min(1).max(16_000),
    trust: MemoryTrustLevelSchema.optional(),
    pinned: z.boolean().optional(),
    expires: z.string().trim().min(1).max(64).optional(),
    roles: z.array(BoundedTagSchema).max(32).optional(),
    source: z.array(BoundedTagSchema).max(32).optional(),
    actor: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'Invalid actor slug')
      .optional(),
    callerSessionId: OptionalString,
    dispatchId: OptionalString,
    askId: OptionalString,
    runId: OptionalString,
    itemNumber: z.number().int().positive().optional()
  })
)

export const MemoryStatusParams = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema.optional(),
    callerSessionId: OptionalString
  })
)

export const MemoryDomainsListParams = lazyZodSchema(() => z.strictObject({}).optional())

export const MemoryDreamerRunParams = lazyZodSchema(() =>
  z
    .strictObject({
      mode: DreamerModeSchema.optional(),
      scopes: z.array(MemoryScopeKeySchema).max(64).optional(),
      force: z.boolean().optional()
    })
    .optional()
)

export const MemoryDreamerModeSetParams = lazyZodSchema(() =>
  z.strictObject({
    mode: DreamerModeSchema
  })
)

export const MemoryHistoryListParams = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema
  })
)

export const MemoryHistoryUndoParams = lazyZodSchema(() =>
  z.strictObject({
    scope: MemoryScopeKeySchema,
    snapshotId: z.string().trim().min(1).max(128)
  })
)

const WorkflowSelfTestFixtureSchema = lazyZodSchema(() =>
  z.strictObject({
    files: z.record(z.string(), z.string()).optional(),
    args: z.array(z.string().max(256)).max(32).optional(),
    env: z.record(z.string(), z.string()).optional()
  })
)

export const MemoryWorkflowProposeSkillParams = lazyZodSchema(() =>
  z.strictObject({
    slug: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Invalid workflow skill slug'),
    trigger: z.string().trim().min(1).max(200),
    roles: z.array(BoundedTagSchema).max(16).optional(),
    projects: z.array(BoundedTagSchema).max(32).optional(),
    stepsMd: z.string().trim().min(1).max(16_000),
    evidence: z.array(BoundedTagSchema).max(64).optional(),
    distinctItems: z.number().int().min(0),
    success: z.number().int().min(0),
    fail: z.number().int().min(0),
    trust: MemoryTrustLevelSchema.optional(),
    scriptLanguage: z.enum(['node', 'powershell', 'sh']).optional(),
    checkScriptContent: z.string().min(1).max(64_000),
    positiveFixture: WorkflowSelfTestFixtureSchema,
    negativeFixture: WorkflowSelfTestFixtureSchema
  })
)

export type MemoryShowInput = z.infer<typeof MemoryShowParams>
export type MemorySearchInput = z.infer<typeof MemorySearchParams>
export type MemoryNoteInput = z.infer<typeof MemoryNoteParams>
export type MemoryStatusInput = z.infer<typeof MemoryStatusParams>
export type MemoryDreamerRunInput = z.infer<typeof MemoryDreamerRunParams>
export type MemoryDreamerModeSetInput = z.infer<typeof MemoryDreamerModeSetParams>
export type MemoryHistoryListInput = z.infer<typeof MemoryHistoryListParams>
export type MemoryHistoryUndoInput = z.infer<typeof MemoryHistoryUndoParams>
export type MemoryWorkflowProposeSkillInput = z.infer<typeof MemoryWorkflowProposeSkillParams>
