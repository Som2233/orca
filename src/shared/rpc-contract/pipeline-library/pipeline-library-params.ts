import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const PipelineScopeSchema = () => z.enum(['primary-bot', 'specific-bots', 'project', 'global'])

const PipelineParameterSlotSchema = () =>
  z
    .object({
      name: z.string().min(1).max(64),
      required: z.boolean().default(true),
      defaultValue: z.string().max(512).optional(),
      description: z.string().max(240).optional()
    })
    .strict()

const PipelineSourceProvenanceSchema = () =>
  z
    .object({
      kind: z.string().min(1).max(64).optional(),
      refId: z.string().min(1).max(128).optional(),
      title: z.string().min(1).max(200).optional(),
      createdAt: z.string().min(1).max(64).optional()
    })
    .strict()

export const PipelineLibraryListParams = lazyZodSchema(() =>
  z
    .object({
      query: z.string().max(200).optional()
    })
    .strict()
    .default({})
)

export const PipelineLibraryCreateDraftParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64).optional(),
      name: z.string().min(1).max(160),
      description: z.string().max(600).optional(),
      body: z.string().max(64_000),
      scope: PipelineScopeSchema().optional(),
      targetBots: z.array(z.string().min(1).max(128)).max(64).optional(),
      targetProjects: z.array(z.string().min(1).max(256)).max(64).optional(),
      slots: z.array(PipelineParameterSlotSchema()).max(64).optional(),
      source: PipelineSourceProvenanceSchema().optional()
    })
    .strict()
)

export const PipelineLibraryUpdateDraftParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64),
      name: z.string().min(1).max(160).optional(),
      description: z.string().max(600).optional(),
      body: z.string().max(64_000).optional(),
      scope: PipelineScopeSchema().optional(),
      targetBots: z.array(z.string().min(1).max(128)).max(64).optional(),
      targetProjects: z.array(z.string().min(1).max(256)).max(64).optional(),
      slots: z.array(PipelineParameterSlotSchema()).max(64).optional()
    })
    .strict()
)

export const PipelineLibraryApproveDraftParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64),
      enabled: z.boolean().optional(),
      name: z.string().min(1).max(160).optional(),
      description: z.string().max(600).optional(),
      body: z.string().max(64_000).optional(),
      scope: PipelineScopeSchema().optional(),
      targetBots: z.array(z.string().min(1).max(128)).max(64).optional(),
      targetProjects: z.array(z.string().min(1).max(256)).max(64).optional(),
      slots: z.array(PipelineParameterSlotSchema()).max(64).optional()
    })
    .strict()
)

export const PipelineLibraryDiscardDraftParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64)
    })
    .strict()
)

export const PipelineLibrarySetEnabledParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64),
      enabled: z.boolean()
    })
    .strict()
)

export const PipelineLibraryDeleteParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64)
    })
    .strict()
)

export const PipelineLibraryRenderLaunchPromptParams = lazyZodSchema(() =>
  z
    .object({
      slug: z.string().min(1).max(64),
      values: z.record(z.string(), z.string()).optional(),
      recordUsage: z.boolean().optional(),
      status: z.enum(['succeeded', 'failed']).optional()
    })
    .strict()
)
