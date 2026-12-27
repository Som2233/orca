import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const PROGRAM_LIFECYCLE_PHASES = ['setup', 'observe', 'active', 'archived'] as const
export type ProgramLifecyclePhase = (typeof PROGRAM_LIFECYCLE_PHASES)[number]

export const UNIVERSAL_MANDATE_TIERS = [
  'M1_READ_AND_REPORT',
  'M2_REVERSIBLE_ROUTINE',
  'M3_HIGH_IMPACT_GATED'
] as const
export type UniversalMandateTier = (typeof UNIVERSAL_MANDATE_TIERS)[number]

export const MANDATE_TIER_RANK: Readonly<Record<UniversalMandateTier, number>> = {
  M1_READ_AND_REPORT: 1,
  M2_REVERSIBLE_ROUTINE: 2,
  M3_HIGH_IMPACT_GATED: 3
}

export function mandateRank(tier: UniversalMandateTier): number {
  return MANDATE_TIER_RANK[tier]
}

export type StandingProgramMountsRef = {
  readOnlyPaths: string[]
  writablePaths: string[]
  worktreeRepos: string[]
  exclusiveResources: string[]
  orcaBrowserProfiles?: string[]
}

export type StandingProgramManifest = {
  schemaVersion: 1
  programId: string
  title: string
  scopeTag: string
  scopeKey: string
  mountsRef: StandingProgramMountsRef
  parentItemNumber: number
  phase: ProgramLifecyclePhase
  defaultMandateTier: UniversalMandateTier
  observeStartedAt?: string | null
  observeMinDays: number
  slaOverrideMs?: number
  ownerPrincipal: string
  allowedPrincipals: string[]
  notes?: string
}

export type M3GrantMode = 'single_api' | 'bounded_ui_lease'
export type M3FinalCommitGate = 'bounded_lease_only' | 'checkout_handoff_to_human'

export type M3ActionPlan = {
  planId: string
  dispatchId: string
  askId: string
  targetBot: string
  grantMode: M3GrantMode
  actionSummary: string
  impactScope: string
  allowedResourceKey?: string
  allowedOrigins?: string[]
  allowedActionClasses?: string[]
  maxWriteOps: number
  finalCommitGate: M3FinalCommitGate
  parameters: Record<string, unknown>
}

export const ProgramLifecyclePhaseSchema = lazyZodSchema(() => z.enum(PROGRAM_LIFECYCLE_PHASES))

export const UniversalMandateTierSchema = lazyZodSchema(() => z.enum(UNIVERSAL_MANDATE_TIERS))

const NonEmptyText = lazyZodSchema(() => z.string().trim().min(1).max(256))
const PathText = lazyZodSchema(() => z.string().trim().min(1).max(1024))

export const StandingProgramMountsRefSchema = lazyZodSchema(() =>
  z.strictObject({
    readOnlyPaths: z.array(PathText).max(128),
    writablePaths: z.array(PathText).max(128),
    worktreeRepos: z.array(NonEmptyText).max(128),
    exclusiveResources: z.array(NonEmptyText).max(128),
    orcaBrowserProfiles: z.array(NonEmptyText).max(32).optional()
  })
)

export const StandingProgramManifestSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(1),
    programId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'Invalid programId format'),
    title: z.string().trim().min(1).max(200),
    scopeTag: NonEmptyText,
    scopeKey: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'Invalid scopeKey format'),
    mountsRef: StandingProgramMountsRefSchema,
    parentItemNumber: z.number().int().nonnegative(),
    phase: ProgramLifecyclePhaseSchema,
    defaultMandateTier: UniversalMandateTierSchema,
    observeStartedAt: z.string().trim().min(1).max(64).nullable().optional(),
    observeMinDays: z.number().int().min(0).max(365),
    slaOverrideMs: z.number().int().positive().max(86_400_000).optional(),
    ownerPrincipal: NonEmptyText,
    allowedPrincipals: z.array(NonEmptyText).max(200),
    notes: z.string().max(4000).optional()
  })
)

export const M3ActionPlanSchema = lazyZodSchema(() =>
  z.strictObject({
    planId: NonEmptyText,
    dispatchId: NonEmptyText,
    askId: NonEmptyText,
    targetBot: NonEmptyText,
    grantMode: z.enum(['single_api', 'bounded_ui_lease']),
    actionSummary: z.string().trim().min(1).max(1000),
    impactScope: z.string().trim().min(1).max(1000),
    allowedResourceKey: NonEmptyText.optional(),
    allowedOrigins: z.array(z.string().trim().min(1).max(512)).max(64).optional(),
    allowedActionClasses: z.array(NonEmptyText).max(64).optional(),
    maxWriteOps: z.number().int().min(1).max(100),
    finalCommitGate: z.enum(['bounded_lease_only', 'checkout_handoff_to_human']),
    parameters: z.record(z.string(), z.unknown())
  })
)
