// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { workspaceOrScratchFileAddress } from '@/runtime/files/runtime-file-routing'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { NativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import {
  openDeliverableArtifactInRightSplit,
  revealDeliverableArtifactInFolder
} from './native-chat-deliverable-artifact-open'

type MockOpenFile = {
  id: string
  mode: string
  filePath: string
  worktreeId: string
  runtimeEnvironmentId: string | null
}

type MockTab = { id: string; groupId: string; entityId: string }
type MockBrowserPage = { id: string; url: string; docLocation?: unknown }

type MockStoreState = {
  openFiles: MockOpenFile[]
  unifiedTabsByWorktree: Record<string, MockTab[]>
  activeGroupIdByWorktree: Record<string, string>
  groupsByWorktree: Record<string, { id: string }[]>
  layoutByWorktree: Record<string, unknown>
  browserTabsByWorktree: Record<string, { id: string }[]>
  browserPagesByWorkspace: Record<string, MockBrowserPage[]>
  openMarkdownPreview: ReturnType<typeof vi.fn>
  openFile: ReturnType<typeof vi.fn>
  createEmptySplitGroup: ReturnType<typeof vi.fn>
  focusGroup: ReturnType<typeof vi.fn>
  activateTab: ReturnType<typeof vi.fn>
  setActiveFile: ReturnType<typeof vi.fn>
}

const BOT_WORKTREE_ID = 'folder:bot-home-1'
const SCRATCH_DELIVERABLE_MD =
  '/state/chat-scratch/0123456789abcdef0123456789abcdef/deliverables/report.md'
const SCRATCH_DELIVERABLE_HTML =
  '/state/chat-scratch/0123456789abcdef0123456789abcdef/deliverables/summary.html'
const SCRATCH_DELIVERABLE_CSV =
  '/state/chat-scratch/0123456789abcdef0123456789abcdef/deliverables/metrics.csv'
const SCRATCH_DELIVERABLE_JSON =
  '/state/chat-scratch/0123456789abcdef0123456789abcdef/deliverables/config.json'
const SCRATCH_DELIVERABLE_PDF =
  '/state/chat-scratch/0123456789abcdef0123456789abcdef/deliverables/deck.pdf'

const LOCAL_BOT_OWNER: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'session-bot-1',
  worktreeId: BOT_WORKTREE_ID,
  tabId: 'tab-chat-1'
}

function makeStoreState(): MockStoreState {
  const openFiles: MockOpenFile[] = []
  const unifiedTabsByWorktree: Record<string, MockTab[]> = {
    [BOT_WORKTREE_ID]: [{ id: 'tab-chat-1', groupId: 'group-left', entityId: 'chat-1' }]
  }
  const browserTabsByWorktree: Record<string, { id: string }[]> = {}
  const browserPagesByWorkspace: Record<string, MockBrowserPage[]> = {}
  return {
    openFiles,
    unifiedTabsByWorktree,
    activeGroupIdByWorktree: { [BOT_WORKTREE_ID]: 'group-left' },
    groupsByWorktree: { [BOT_WORKTREE_ID]: [{ id: 'group-left' }] },
    layoutByWorktree: {},
    browserTabsByWorktree,
    browserPagesByWorkspace,
    openMarkdownPreview: vi.fn(),
    openFile: vi.fn(async (..._args: unknown[]) => 'file-edit-1'),
    createEmptySplitGroup: vi.fn(() => 'group-right'),
    focusGroup: vi.fn(),
    activateTab: vi.fn(),
    setActiveFile: vi.fn()
  }
}

let currentState: MockStoreState = makeStoreState()

const mocks = vi.hoisted(() => ({
  isWebClientLocation: vi.fn(() => false),
  isRevealOrEditorOpenBlocked: vi.fn(() => false),
  revealInFileManager: vi.fn(async (..._args: unknown[]) => {}),
  openFilePreviewToSide: vi.fn((..._args: unknown[]) => {}),
  activateBrowserWorkspaceTab: vi.fn((..._args: unknown[]) => true),
  openRuntimeFileWithDefaultApp: vi.fn(async (..._args: unknown[]) => true),
  toastInfo: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => currentState }
}))

vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: () => mocks.isWebClientLocation()
}))

vi.mock('@/lib/files/os-open/local-path-open-guard', () => ({
  isRevealOrEditorOpenBlocked: () => mocks.isRevealOrEditorOpenBlocked()
}))

vi.mock('@/lib/files/os-open/reveal-in-file-manager', () => ({
  revealInFileManager: (...args: unknown[]) => mocks.revealInFileManager(...args)
}))

vi.mock('@/lib/browser/documents/file-preview', () => ({
  openFilePreviewToSide: (...args: unknown[]) => mocks.openFilePreviewToSide(...args)
}))

vi.mock('@/lib/browser/workspace/browser-workspace-tab-activation', () => ({
  activateBrowserWorkspaceTab: (...args: unknown[]) => mocks.activateBrowserWorkspaceTab(...args)
}))

vi.mock('@/runtime/files/reads/runtime-file-default-app-open', () => ({
  openRuntimeFileWithDefaultApp: (...args: unknown[]) =>
    mocks.openRuntimeFileWithDefaultApp(...args)
}))

vi.mock('sonner', () => ({
  toast: {
    info: (...args: unknown[]) => mocks.toastInfo(...args),
    error: (...args: unknown[]) => mocks.toastError(...args)
  }
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWebClientLocation.mockReturnValue(false)
  mocks.isRevealOrEditorOpenBlocked.mockReturnValue(false)
  currentState = makeStoreState()
})

describe('openDeliverableArtifactInRightSplit & bot-session scratch routing', () => {
  it('opens markdown deliverables in right-split preview and deduplicates already-open tabs', async () => {
    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/report.md',
      name: 'report.md',
      resolvedPath: SCRATCH_DELIVERABLE_MD,
      extension: '.md',
      mimeKind: 'markdown'
    })

    expect(currentState.createEmptySplitGroup).toHaveBeenCalledWith(
      BOT_WORKTREE_ID,
      'group-left',
      'right',
      { activate: false }
    )
    expect(currentState.openMarkdownPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: SCRATCH_DELIVERABLE_MD,
        relativePath: SCRATCH_DELIVERABLE_MD,
        worktreeId: BOT_WORKTREE_ID,
        language: 'markdown',
        readOnly: true
      }),
      { targetGroupId: 'group-right', placementWorkspaceId: BOT_WORKTREE_ID }
    )

    currentState.openFiles.push({
      id: 'md-preview-1',
      mode: 'markdown-preview',
      filePath: SCRATCH_DELIVERABLE_MD,
      worktreeId: BOT_WORKTREE_ID,
      runtimeEnvironmentId: null
    })
    currentState.unifiedTabsByWorktree[BOT_WORKTREE_ID]!.push({
      id: 'tab-preview-1',
      groupId: 'group-right',
      entityId: 'md-preview-1'
    })

    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/report.md',
      name: 'report.md',
      resolvedPath: SCRATCH_DELIVERABLE_MD,
      extension: '.md',
      mimeKind: 'markdown'
    })

    expect(currentState.openMarkdownPreview).toHaveBeenCalledTimes(1)
    expect(currentState.focusGroup).toHaveBeenCalledWith(BOT_WORKTREE_ID, 'group-right')
    expect(currentState.activateTab).toHaveBeenCalledWith('tab-preview-1')
    expect(currentState.setActiveFile).toHaveBeenCalledWith('md-preview-1')
  })

  it('opens HTML deliverables in right split and deduplicates existing browser tabs', async () => {
    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/summary.html',
      name: 'summary.html',
      resolvedPath: SCRATCH_DELIVERABLE_HTML,
      extension: '.html',
      mimeKind: 'html'
    })
    expect(mocks.openFilePreviewToSide).toHaveBeenCalledWith({
      language: 'html',
      filePath: SCRATCH_DELIVERABLE_HTML,
      worktreeId: BOT_WORKTREE_ID,
      sourceGroupId: 'group-left'
    })

    currentState.browserTabsByWorktree[BOT_WORKTREE_ID] = [{ id: 'browser-ws-1' }]
    currentState.browserPagesByWorkspace['browser-ws-1'] = [
      {
        id: 'page-1',
        url: 'about:blank',
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: BOT_WORKTREE_ID,
          filePath: SCRATCH_DELIVERABLE_HTML
        }
      }
    ]
    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/summary.html',
      name: 'summary.html',
      resolvedPath: SCRATCH_DELIVERABLE_HTML,
      extension: '.html',
      mimeKind: 'html'
    })

    expect(mocks.openFilePreviewToSide).toHaveBeenCalledTimes(1)
    expect(mocks.activateBrowserWorkspaceTab).toHaveBeenCalledWith({
      worktreeId: BOT_WORKTREE_ID,
      workspaceId: 'browser-ws-1',
      pageId: 'page-1'
    })
  })

  it('opens CSV without readOnly (preserving CsvViewer), opens JSON with readOnly: true, and deduplicates', async () => {
    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/metrics.csv',
      name: 'metrics.csv',
      resolvedPath: SCRATCH_DELIVERABLE_CSV,
      extension: '.csv',
      mimeKind: 'csv'
    })
    expect(currentState.openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: SCRATCH_DELIVERABLE_CSV,
        relativePath: SCRATCH_DELIVERABLE_CSV,
        worktreeId: BOT_WORKTREE_ID,
        mode: 'edit'
      }),
      expect.objectContaining({ targetGroupId: 'group-right', preview: false })
    )
    expect(currentState.openFile.mock.calls[0]?.[0]).not.toHaveProperty('readOnly')

    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/config.json',
      name: 'config.json',
      resolvedPath: SCRATCH_DELIVERABLE_JSON,
      extension: '.json',
      mimeKind: 'json'
    })
    expect(currentState.openFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filePath: SCRATCH_DELIVERABLE_JSON,
        relativePath: SCRATCH_DELIVERABLE_JSON,
        worktreeId: BOT_WORKTREE_ID,
        mode: 'edit',
        readOnly: true
      }),
      expect.objectContaining({ targetGroupId: 'group-right', preview: false })
    )

    currentState.openFiles.push({
      id: 'file-edit-1',
      mode: 'edit',
      filePath: SCRATCH_DELIVERABLE_CSV,
      worktreeId: BOT_WORKTREE_ID,
      runtimeEnvironmentId: null
    })
    currentState.unifiedTabsByWorktree[BOT_WORKTREE_ID]!.push({
      id: 'tab-csv-1',
      groupId: 'group-right',
      entityId: 'file-edit-1'
    })

    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/metrics.csv',
      name: 'metrics.csv',
      resolvedPath: SCRATCH_DELIVERABLE_CSV,
      extension: '.csv',
      mimeKind: 'csv'
    })
    expect(currentState.openFile).toHaveBeenCalledTimes(2)
    expect(currentState.activateTab).toHaveBeenCalledWith('tab-csv-1')
  })

  it('opens PDF deliverables in default app on desktop and shows desktop-only notice on Web', async () => {
    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/deck.pdf',
      name: 'deck.pdf',
      resolvedPath: SCRATCH_DELIVERABLE_PDF,
      extension: '.pdf',
      mimeKind: 'pdf'
    })
    expect(mocks.openRuntimeFileWithDefaultApp).toHaveBeenCalledWith({
      target: LOCAL_BOT_OWNER.target,
      filePath: SCRATCH_DELIVERABLE_PDF,
      relativePath: SCRATCH_DELIVERABLE_PDF,
      worktreeId: BOT_WORKTREE_ID
    })
    expect(mocks.toastInfo).toHaveBeenCalled()

    mocks.isWebClientLocation.mockReturnValue(true)
    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/deck.pdf',
      name: 'deck.pdf',
      resolvedPath: SCRATCH_DELIVERABLE_PDF,
      extension: '.pdf',
      mimeKind: 'pdf'
    })
    expect(mocks.openRuntimeFileWithDefaultApp).toHaveBeenCalledTimes(1)
    expect(mocks.toastInfo).toHaveBeenCalledTimes(2)
  })

  it('routes bot-session scratch paths via user-file (local) and chatScratchFileAddress (remote), and handles reveal fallback', async () => {
    const ownerState: WorktreeRuntimeOwnerState = {
      folderWorkspaces: [
        {
          id: 'bot-home-1',
          folderPath: '/bot-home',
          projectGroupId: 'group-local',
          connectionId: undefined,
          executionHostId: 'local'
        }
      ],
      projectGroups: [
        {
          id: 'group-local',
          connectionId: undefined,
          executionHostId: 'local'
        }
      ],
      repos: [],
      worktreesByRepo: {}
    }
    const localAccess = editorTabFileAccess(ownerState, {
      filePath: SCRATCH_DELIVERABLE_MD,
      relativePath: SCRATCH_DELIVERABLE_MD,
      worktreeId: BOT_WORKTREE_ID,
      runtimeEnvironmentId: null,
      readOnly: true
    })
    expect(localAccess).toEqual({ kind: 'user-file' })

    expect(
      workspaceOrScratchFileAddress(BOT_WORKTREE_ID, SCRATCH_DELIVERABLE_MD, SCRATCH_DELIVERABLE_MD)
    ).toEqual({
      root: '/state/chat-scratch/0123456789abcdef0123456789abcdef',
      worktreeSelector: 'path:/state/chat-scratch/0123456789abcdef0123456789abcdef',
      relativePath: 'deliverables/report.md'
    })

    await revealDeliverableArtifactInFolder(LOCAL_BOT_OWNER, SCRATCH_DELIVERABLE_MD)
    expect(mocks.revealInFileManager).toHaveBeenCalledWith(SCRATCH_DELIVERABLE_MD, 'local')

    mocks.isRevealOrEditorOpenBlocked.mockReturnValue(true)
    await revealDeliverableArtifactInFolder(LOCAL_BOT_OWNER, SCRATCH_DELIVERABLE_MD)
    expect(mocks.revealInFileManager).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('routes Windows chat-scratch deliverables cleanly for local user-file restore, remote addressing, and right-split preview', async () => {
    const winScratchMd =
      'C:\\Users\\dev\\AppData\\Roaming\\orca\\chat-scratch\\0123456789abcdef0123456789abcdef\\deliverables\\architecture-spec-v1.md'
    const ownerState: WorktreeRuntimeOwnerState = {
      folderWorkspaces: [
        {
          id: 'bot-home-1',
          folderPath: 'C:\\Users\\dev\\.orca\\bots\\bot-1',
          projectGroupId: 'group-local',
          connectionId: undefined,
          executionHostId: 'local'
        }
      ],
      projectGroups: [
        {
          id: 'group-local',
          connectionId: undefined,
          executionHostId: 'local'
        }
      ],
      repos: [],
      worktreesByRepo: {}
    }

    expect(
      editorTabFileAccess(ownerState, {
        filePath: winScratchMd,
        relativePath: winScratchMd,
        worktreeId: BOT_WORKTREE_ID,
        runtimeEnvironmentId: null,
        readOnly: true
      })
    ).toEqual({ kind: 'user-file' })

    expect(workspaceOrScratchFileAddress(BOT_WORKTREE_ID, winScratchMd, winScratchMd)).toEqual({
      root: 'C:\\Users\\dev\\AppData\\Roaming\\orca\\chat-scratch\\0123456789abcdef0123456789abcdef',
      worktreeSelector:
        'path:C:\\Users\\dev\\AppData\\Roaming\\orca\\chat-scratch\\0123456789abcdef0123456789abcdef',
      relativePath: 'deliverables/architecture-spec-v1.md'
    })

    await openDeliverableArtifactInRightSplit(LOCAL_BOT_OWNER, {
      file: 'deliverables/architecture-spec-v1.md',
      name: 'architecture-spec-v1.md',
      resolvedPath: winScratchMd,
      extension: '.md',
      mimeKind: 'markdown'
    })
    expect(currentState.openMarkdownPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: winScratchMd,
        relativePath: winScratchMd,
        worktreeId: BOT_WORKTREE_ID,
        readOnly: true
      }),
      { targetGroupId: 'group-right', placementWorkspaceId: BOT_WORKTREE_ID }
    )
  })
})
