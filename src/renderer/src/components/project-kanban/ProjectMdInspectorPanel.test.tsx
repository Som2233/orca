// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectKanbanProject,
  ProjectKanbanProjectMdDocument
} from '../../../../shared/project-kanban/project-kanban-types'
import { ProjectMdInspectorPanel } from './ProjectMdInspectorPanel'

const callRuntimeRpcMock = vi.fn()
const openInExternalEditorMock = vi.fn()
const openPathMock = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/components/bots/BotAvatar', () => ({
  BotAvatar: ({ bot }: { bot: { name: string } }) => <span>{bot.name}</span>
}))

const PROJECT: ProjectKanbanProject = {
  id: 'proj-docs',
  name: 'Docs Project',
  kind: 'folder',
  rootPath: '/projects/docs',
  badgeColor: '#10b981',
  hasProjectMd: true,
  projectMdPath: '/projects/docs/PROJECT.md',
  projectMdExcerpt: null,
  instructionsPath: null,
  activeAutomationCount: 0,
  boundBotIds: []
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  openInExternalEditorMock.mockReset().mockResolvedValue(undefined)
  openPathMock.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      shell: {
        openInExternalEditor: openInExternalEditorMock,
        openPath: openPathMock
      }
    }
  })
})

afterEach(() => {
  cleanup()
})

describe('ProjectMdInspectorPanel', () => {
  it('disables inline edit and overwrite save when PROJECT.md is truncated and directs users to Open in Editor', async () => {
    const truncatedDoc: ProjectKanbanProjectMdDocument = {
      projectId: PROJECT.id,
      rootPath: PROJECT.rootPath,
      relativePath: 'PROJECT.md',
      filePath: '/projects/docs/PROJECT.md',
      exists: true,
      content: '# Truncated Preview\nOnly the first 32 KB.',
      maxBytes: 32_768,
      truncated: true,
      totalBytes: 40_960
    }
    callRuntimeRpcMock.mockResolvedValueOnce(truncatedDoc)

    render(
      <ProjectMdInspectorPanel project={PROJECT} bots={[]} onSaved={vi.fn()} onClose={vi.fn()} />
    )

    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toContain('Open in Editor')
    expect(notice.textContent).toContain('32 KB')

    const editButton = screen.getByRole('button', { name: 'Edit' })
    expect(editButton.hasAttribute('disabled')).toBe(true)

    const saveButton = screen.getByRole('button', { name: 'Save' })
    expect(saveButton.hasAttribute('disabled')).toBe(true)

    fireEvent.click(editButton)
    expect(screen.queryByRole('textbox')).toBeNull()

    fireEvent.click(saveButton)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'local' },
      'projectKanban.getProjectMd',
      { projectId: PROJECT.id }
    )

    const openButtons = screen.getAllByRole('button', { name: 'Open in Editor' })
    fireEvent.click(openButtons[0]!)
    await waitFor(() => {
      expect(openInExternalEditorMock).toHaveBeenCalledWith({
        path: '/projects/docs/PROJECT.md',
        ownerHostId: LOCAL_EXECUTION_HOST_ID
      })
    })
  })
})
