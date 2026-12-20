import {
  ProjectKanbanCreateProject,
  ProjectKanbanGetOverview,
  ProjectKanbanGetProjectMd,
  ProjectKanbanProbeDirectory,
  ProjectKanbanSaveProjectMd
} from '../../shared/rpc-contract/project-kanban-params'
import { defineMethod } from '../runtime/rpc/core'
import { ownerOnly } from '../runtime/rpc/methods/bots-caller-gates'
import {
  buildProjectKanbanOverview,
  createRuntimeKanbanOverviewDeps
} from './project-kanban-overview'
import {
  readProjectMdDocument,
  resolvePrimaryLocalProjectRoot,
  writeProjectMdDocument
} from './project-md'
import { createUniversalProject, probeUniversalProjectDirectory } from './universal-project-create'

export const PROJECT_KANBAN_METHODS = [
  defineMethod({
    name: 'projectKanban.getOverview',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectKanbanGetOverview,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can view the project board overview.')
      return buildProjectKanbanOverview(createRuntimeKanbanOverviewDeps(context.runtime), {
        includeArchivedDone: params.includeArchivedDone === true
      })
    }
  }),
  defineMethod({
    name: 'projectKanban.probeDirectory',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectKanbanProbeDirectory,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can inspect local project directories.')
      return probeUniversalProjectDirectory(params.path)
    }
  }),
  defineMethod({
    name: 'projectKanban.createProject',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectKanbanCreateProject,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can create projects.')
      return createUniversalProject(context.runtime, {
        directoryPath: params.directoryPath,
        displayName: params.displayName,
        initGit: params.initGit === true,
        createProjectMd: params.createProjectMd !== false,
        bindBotId: params.bindBotId ?? null
      })
    }
  }),
  defineMethod({
    name: 'projectKanban.getProjectMd',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectKanbanGetProjectMd,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can read project context files.')
      const project = context.runtime.listProjects().find((entry) => entry.id === params.projectId)
      if (!project) {
        throw new Error(`Project not found: ${params.projectId}`)
      }
      const reposById = new Map(context.runtime.listVisibleRepos().map((repo) => [repo.id, repo]))
      const rootPath = resolvePrimaryLocalProjectRoot(
        project,
        reposById,
        context.runtime.listVisibleProjectHostSetups()
      )
      return readProjectMdDocument(project.id, rootPath, project.config?.instructionsPath)
    }
  }),
  defineMethod({
    name: 'projectKanban.saveProjectMd',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectKanbanSaveProjectMd,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can edit project context files.')
      const project = context.runtime.listProjects().find((entry) => entry.id === params.projectId)
      if (!project) {
        throw new Error(`Project not found: ${params.projectId}`)
      }
      const reposById = new Map(context.runtime.listVisibleRepos().map((repo) => [repo.id, repo]))
      const rootPath = resolvePrimaryLocalProjectRoot(
        project,
        reposById,
        context.runtime.listVisibleProjectHostSetups()
      )
      if (!rootPath) {
        throw new Error('This project does not have a local root directory on this host.')
      }
      await writeProjectMdDocument(rootPath, params.content, project.config?.instructionsPath)
      return readProjectMdDocument(project.id, rootPath, project.config?.instructionsPath)
    }
  })
]
