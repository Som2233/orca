import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalBoolean, requiredString } from './rpc-param-primitives'

export const ProjectKanbanGetOverview = lazyZodSchema(() =>
  z.object({
    includeArchivedDone: OptionalBoolean
  })
)

export const ProjectKanbanProbeDirectory = lazyZodSchema(() =>
  z.object({
    path: requiredString('Missing directory path')
  })
)

export const ProjectKanbanCreateProject = lazyZodSchema(() =>
  z.object({
    directoryPath: requiredString('Missing directory path'),
    displayName: requiredString('Missing display name'),
    initGit: OptionalBoolean,
    createProjectMd: OptionalBoolean,
    bindBotId: z.string().min(1).nullable().optional()
  })
)

export const ProjectKanbanGetProjectMd = lazyZodSchema(() =>
  z.object({
    projectId: requiredString('Missing projectId')
  })
)

export const ProjectKanbanSaveProjectMd = lazyZodSchema(() =>
  z.object({
    projectId: requiredString('Missing projectId'),
    content: z.string().max(32_768, 'PROJECT.md content exceeds the 32 KB limit.')
  })
)

export const ProjectKanbanOpenPopout = lazyZodSchema(() => z.object({}))

export type ProjectKanbanGetOverviewParams = z.infer<typeof ProjectKanbanGetOverview>
export type ProjectKanbanProbeDirectoryParams = z.infer<typeof ProjectKanbanProbeDirectory>
export type ProjectKanbanCreateProjectParams = z.infer<typeof ProjectKanbanCreateProject>
export type ProjectKanbanGetProjectMdParams = z.infer<typeof ProjectKanbanGetProjectMd>
export type ProjectKanbanSaveProjectMdParams = z.infer<typeof ProjectKanbanSaveProjectMd>
