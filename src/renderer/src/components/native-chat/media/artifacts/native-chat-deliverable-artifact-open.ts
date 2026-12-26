import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { activateBrowserWorkspaceTab } from '@/lib/browser/workspace/browser-workspace-tab-activation'
import { openFilePreviewToSide } from '@/lib/browser/documents/file-preview'
import { sideGroupPlacement } from '@/lib/browser/documents/side-group-placement'
import { absolutePathToFileUri } from '@/lib/editor/markdown/markdown-internal-links'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { openRuntimeFileWithDefaultApp } from '@/runtime/files/reads/runtime-file-default-app-open'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { browserPageDocLocationsEqual } from '../../../../../../shared/browser/workspaces/browser-page-doc-location'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { NativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import type { DeliverableArtifactDocument } from './native-chat-deliverable-artifact-client'

type OpenableDeliverableArtifact = Pick<
  DeliverableArtifactDocument,
  'file' | 'name' | 'resolvedPath' | 'extension' | 'mimeKind'
>

function sourceGroupIdForOwner(
  state: ReturnType<typeof useAppStore.getState>,
  owner: NativeChatVisualOwner
): string | null {
  if (!owner.tabId) {
    return null
  }
  const tab = (state.unifiedTabsByWorktree?.[owner.worktreeId] ?? []).find(
    (candidate) => candidate.id === owner.tabId
  )
  return tab?.groupId ?? null
}

function runtimeEnvIdForOwner(owner: NativeChatVisualOwner): string | null {
  return owner.target.kind === 'environment' ? owner.target.environmentId : null
}

function focusExistingEditorTab(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  fileId: string
): boolean {
  const tab = (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
    (candidate) => candidate.entityId === fileId
  )
  if (!tab) {
    return false
  }
  state.focusGroup?.(worktreeId, tab.groupId)
  state.activateTab?.(tab.id)
  state.setActiveFile?.(fileId)
  return true
}

function focusExistingHtmlTab(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  filePath: string
): boolean {
  const expectedUrl = absolutePathToFileUri(filePath)
  const docLocation = { kind: 'workspace-doc' as const, worktreeId, filePath }
  for (const tab of state.browserTabsByWorktree?.[worktreeId] ?? []) {
    const page = (state.browserPagesByWorkspace?.[tab.id] ?? []).find(
      (candidate) =>
        candidate.url === expectedUrl ||
        browserPageDocLocationsEqual(candidate.docLocation ?? null, docLocation)
    )
    if (page) {
      if (!activateBrowserWorkspaceTab({ worktreeId, workspaceId: tab.id, pageId: page.id })) {
        state.setActiveBrowserTab?.(tab.id)
        state.setActiveBrowserPage?.(tab.id, page.id)
      }
      return true
    }
  }
  return false
}

function resolveOrCreateRightSplitGroupId(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  sourceGroupId: string | null
): string | undefined {
  const side = sideGroupPlacement(state, worktreeId, sourceGroupId)
  if (!side) {
    return undefined
  }
  return (
    side.existingSibling ??
    state.createEmptySplitGroup?.(worktreeId, side.sourceGroupId, 'right', { activate: false }) ??
    undefined
  )
}

export function canRevealDeliverableArtifactInFolder(owner: NativeChatVisualOwner): boolean {
  if (isWebClientLocation()) {
    return false
  }
  return !isRevealOrEditorOpenBlocked(getRuntimeTargetHostId(owner.target))
}

export async function revealDeliverableArtifactInFolder(
  owner: NativeChatVisualOwner,
  resolvedPath: string
): Promise<void> {
  if (!canRevealDeliverableArtifactInFolder(owner)) {
    toast.error(
      translate(
        'components.native-chat.deliverableArtifact.revealUnsupported',
        'Show in folder is only available on local desktop.'
      )
    )
    return
  }
  await revealInFileManager(resolvedPath, getRuntimeTargetHostId(owner.target))
}

/** Open a validated session deliverable in a right split-pane tab, reusing an existing tab when already open. */
export async function openDeliverableArtifactInRightSplit(
  owner: NativeChatVisualOwner,
  artifact: OpenableDeliverableArtifact
): Promise<void> {
  const state = useAppStore.getState()
  const { worktreeId } = owner
  const runtimeEnvironmentId = runtimeEnvIdForOwner(owner)
  const sourceGroupId = sourceGroupIdForOwner(state, owner)
  const { resolvedPath, mimeKind, name } = artifact

  if (mimeKind === 'markdown') {
    const existing = state.openFiles.find(
      (candidate) =>
        candidate.mode === 'markdown-preview' &&
        candidate.filePath === resolvedPath &&
        candidate.worktreeId === worktreeId &&
        (candidate.runtimeEnvironmentId ?? null) === runtimeEnvironmentId
    )
    if (existing && focusExistingEditorTab(state, worktreeId, existing.id)) {
      return
    }
    const targetGroupId = resolveOrCreateRightSplitGroupId(state, worktreeId, sourceGroupId)
    state.openMarkdownPreview(
      {
        filePath: resolvedPath,
        relativePath: resolvedPath,
        worktreeId,
        runtimeEnvironmentId,
        language: 'markdown',
        readOnly: true
      },
      { targetGroupId, placementWorkspaceId: worktreeId }
    )
    if (targetGroupId) {
      useAppStore.getState().focusGroup?.(worktreeId, targetGroupId)
    }
    return
  }

  if (mimeKind === 'html') {
    if (focusExistingHtmlTab(state, worktreeId, resolvedPath)) {
      return
    }
    openFilePreviewToSide({
      language: 'html',
      filePath: resolvedPath,
      worktreeId,
      sourceGroupId
    })
    return
  }

  if (mimeKind === 'pdf') {
    if (isWebClientLocation()) {
      toast.info(
        translate(
          'components.native-chat.deliverableArtifact.pdfDesktopOnly',
          'Opening PDF files in an external application is only available on desktop.'
        )
      )
      return
    }
    const opened = await openRuntimeFileWithDefaultApp({
      target: owner.target,
      filePath: resolvedPath,
      relativePath: resolvedPath,
      worktreeId
    }).catch(() => false)
    if (opened) {
      toast.info(
        translate(
          'components.native-chat.deliverableArtifact.openedInDefaultApp',
          'Opened {{name}} in your default app.',
          { name }
        )
      )
    } else {
      toast.error(
        translate(
          'components.native-chat.deliverableArtifact.openExternalFailed',
          'Could not open {{name}} in your default app.',
          { name }
        )
      )
    }
    return
  }

  const existing = state.openFiles.find(
    (candidate) =>
      candidate.mode === 'edit' &&
      candidate.filePath === resolvedPath &&
      candidate.worktreeId === worktreeId &&
      (candidate.runtimeEnvironmentId ?? null) === runtimeEnvironmentId
  )
  if (existing && focusExistingEditorTab(state, worktreeId, existing.id)) {
    return
  }
  const targetGroupId = resolveOrCreateRightSplitGroupId(state, worktreeId, sourceGroupId)
  // Keep CSV/SVG editable-mode so EditorPanel retains CsvViewer/SvgViewer (rawReadOnly forces plaintext);
  // keep text/JSON/YAML/bitmap images read-only so 0o444 copied deliverables never open writable or widen document-folder access.
  const preserveRichViewer = artifact.extension === '.csv' || artifact.extension === '.svg'
  await state.openFile(
    {
      filePath: resolvedPath,
      relativePath: resolvedPath,
      worktreeId,
      runtimeEnvironmentId,
      language: detectLanguage(name),
      mode: 'edit',
      ...(preserveRichViewer ? {} : { readOnly: true })
    },
    { targetGroupId, placementWorkspaceId: worktreeId, preview: false, focusEditor: true }
  )
  if (targetGroupId) {
    useAppStore.getState().focusGroup?.(worktreeId, targetGroupId)
  }
}
