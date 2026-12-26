import { useAppStore } from '@/store/index'
import { editorViewPlacement } from '@/store/slices/editor/tabs/editor-view-placement'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { getEditorPanelRenderModel } from './editor-panel-render-model'

export function editorPanelFileActions(
  file: OpenFile,
  viewStateId: string | null,
  model: Pick<ReturnType<typeof getEditorPanelRenderModel>, 'openFileState' | 'resolvedLanguage'>
) {
  const handleOpenDiffTargetFile = (preferredMarkdownViewMode?: 'rich'): void => {
    if (!model.openFileState.canOpen) {
      return
    }
    const { openFile, setEditorViewMode, setMarkdownViewMode } = useAppStore.getState()
    const openedFileId = openFile(
      {
        filePath: file.filePath,
        relativePath: file.relativePath,
        worktreeId: file.worktreeId,
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        language: detectLanguage(file.relativePath),
        mode: 'edit'
      },
      editorViewPlacement(useAppStore.getState(), file, viewStateId)
    )
    if (!preferredMarkdownViewMode) {
      return
    }
    const setView = (fileId: string) => {
      setEditorViewMode(fileId, 'edit')
      setMarkdownViewMode(fileId, preferredMarkdownViewMode)
    }
    if (typeof openedFileId === 'string') {
      setView(openedFileId)
    } else {
      void openedFileId.then((id) => {
        if (id) {
          setView(id)
        }
      })
    }
  }
  const handleOpenMarkdownPreview = (): void => {
    useAppStore.getState().openMarkdownPreview(
      {
        filePath: file.filePath,
        relativePath: file.relativePath,
        worktreeId: file.worktreeId,
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        language: model.resolvedLanguage
      },
      {
        sourceFileId: file.id,
        ...editorViewPlacement(useAppStore.getState(), file, viewStateId)
      }
    )
  }
  const handleOpenMarkdownSource = (): void => {
    const { openFile, setEditorViewMode, setMarkdownViewMode } = useAppStore.getState()
    const openedFileId = openFile(
      {
        filePath: file.filePath,
        relativePath: file.relativePath,
        worktreeId: file.worktreeId,
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        externalSshTargetId: file.externalSshTargetId,
        terminalArtifactGrantId: file.terminalArtifactGrantId,
        language: 'markdown',
        mode: 'edit',
        ...(file.readOnly ? { readOnly: true } : {})
      },
      editorViewPlacement(useAppStore.getState(), file, viewStateId)
    )
    const setSource = (fileId: string) => {
      setEditorViewMode(fileId, 'edit')
      setMarkdownViewMode(fileId, 'source')
    }
    if (typeof openedFileId === 'string') {
      setSource(openedFileId)
    } else {
      void openedFileId.then((id) => {
        if (id) {
          setSource(id)
        }
      })
    }
  }
  return { handleOpenDiffTargetFile, handleOpenMarkdownPreview, handleOpenMarkdownSource }
}
