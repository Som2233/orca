import { basename } from 'node:path'
import type { ProjectKanbanCreateProjectResult } from '../../shared/project-kanban/project-kanban-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { resolveRepoPathArgument } from './repo-path-arguments'

export const PROJECT_CREATE_HANDLERS: Record<string, CommandHandler> = {
  'project create': async ({ flags, client, cwd, json }) => {
    const rawPath = getRequiredStringFlag(flags, 'path')
    const resolvedPath = resolveRepoPathArgument(rawPath, cwd, client.isRemote, 'Project create')
    const displayName =
      getOptionalStringFlag(flags, 'name')?.trim() || basename(resolvedPath) || resolvedPath
    const result = await client.call<ProjectKanbanCreateProjectResult>(
      'projectKanban.createProject',
      {
        directoryPath: resolvedPath,
        displayName,
        initGit: flags.get('init-git') === true,
        createProjectMd: flags.get('no-project-md') !== true,
        bindBotId: getOptionalStringFlag(flags, 'bot') ?? null
      }
    )
    printResult(result, json, (created) =>
      [
        `Created project: ${created.displayName} (${created.kind})`,
        `  ID: ${created.projectId}`,
        `  Path: ${created.rootPath}`,
        created.projectMdPath
          ? `  PROJECT.md: ${created.projectMdPath}${created.createdProjectMd ? ' (created)' : ''}`
          : null,
        created.boundBotId ? `  Bound bot: ${created.boundBotId}` : null
      ]
        .filter(Boolean)
        .join('\n')
    )
  }
}
