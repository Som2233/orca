// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  clearInspectedRightSidebarBot,
  getInspectedRightSidebarBotRef,
  isPrimaryBotWorkspaceActive,
  setInspectedRightSidebarBot,
  useRightSidebarBot
} from './right-sidebar-inspected-bot'
import { openBotStandaloneWindow } from './open-bot-standalone-window'
import { NativeChatCompactionNotice } from '../native-chat/messages/notices/NativeChatCompactionNotice'
import { NativeChatVisualOwnerContext } from '../native-chat/media/visuals/native-chat-visual-owner'

const {
  claimWindowItemMock,
  selectInOwnerWindowMock,
  activateTabMock,
  setActiveWorktreeMock,
  usePrimaryConsoleSnapshotMock,
  ownershipState,
  storeState
} = vi.hoisted(() => ({
  claimWindowItemMock: vi.fn(),
  selectInOwnerWindowMock: vi.fn(),
  activateTabMock: vi.fn(),
  setActiveWorktreeMock: vi.fn(),
  usePrimaryConsoleSnapshotMock: vi.fn(),
  ownershipState: {
    thisWindowKey: 'main',
    claims: [] as {
      windowKey: string
      claims: { kind: string; botId?: string; hostId?: string }[]
    }[]
  },
  storeState: {
    activeView: 'terminal' as string,
    activeWorktreeId: 'folder:ws-primary' as string | null,
    primaryBotId: 'bot-primary' as string | null,
    subscribers: new Set<(s: unknown, p: unknown) => void>()
  }
}))

const primaryBot: Bot = {
  id: 'bot-primary',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Primary Assistant',
  folderWorkspaceId: 'ws-primary',
  chatSessionId: 'sess-primary-home',
  agent: 'claude',
  paused: false
} as Bot

const subBot: Bot = {
  id: 'bot-worker',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Worker Assistant',
  folderWorkspaceId: 'ws-worker',
  chatSessionId: 'sess-worker-home',
  agent: 'claude',
  paused: false
} as Bot

vi.mock('@/store/index', () => {
  const useAppStore = (selector?: (s: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState
  useAppStore.getState = () => storeState
  useAppStore.subscribe = (listener: (s: unknown, p: unknown) => void) => {
    storeState.subscribers.add(listener)
    return () => storeState.subscribers.delete(listener)
  }
  return { useAppStore }
})

vi.mock('@/store', () => {
  const useAppStore = (selector?: (s: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState
  useAppStore.getState = () => storeState
  return { useAppStore }
})

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (key: keyof typeof storeState) => storeState[key],
  useAppStoreFields: (_fields: readonly string[], selector: (s: typeof storeState) => unknown) =>
    selector(storeState),
  subscribeAppStoreKeys: (_keys: readonly string[], listener: () => void) => {
    storeState.subscribers.add(listener)
    return () => storeState.subscribers.delete(listener)
  }
}))

vi.mock('@/store/actions', () => ({
  appStoreActions: {
    setActiveWorktree: (...args: unknown[]) => setActiveWorktreeMock(...args)
  }
}))

vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => [primaryBot, subBot]
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => [primaryBot, subBot]
}))

vi.mock('./bot-workspace', () => ({
  useBotForWorkspace: (workspaceId: string | null) => {
    if (workspaceId === folderWorkspaceKey('ws-primary')) {
      return primaryBot
    }
    if (workspaceId === folderWorkspaceKey('ws-worker')) {
      return subBot
    }
    return null
  }
}))

vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  claimWindowItem: (...args: unknown[]) => claimWindowItemMock(...args),
  currentWindowKey: () => ownershipState.thisWindowKey,
  getWindowOwnershipSnapshot: () => ({ claims: ownershipState.claims, ownerByWorkspace: {} }),
  selectInOwnerWindow: (...args: unknown[]) => selectInOwnerWindowMock(...args),
  workspaceRefForRenderer: (workspaceKey: string, hostId: string) => ({ workspaceKey, hostId })
}))

vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: (...args: unknown[]) => activateTabMock(...args)
}))

vi.mock('@/store/folder-workspaces/folder-workspace-record-index', () => ({
  selectFolderWorkspaceOnHost: () => ({ id: 'ws-worker', hostId: LOCAL_EXECUTION_HOST_ID })
}))

vi.mock('./primary-console-client', () => ({
  usePrimaryConsoleSnapshot: (...args: unknown[]) => usePrimaryConsoleSnapshotMock(...args)
}))

const REPO_VISUAL_OWNER = {
  target: { kind: 'local' as const },
  sessionId: 'sess-repo-1',
  worktreeId: 'git-wt-1'
}

const PRIMARY_VISUAL_OWNER = {
  target: { kind: 'local' as const },
  sessionId: 'sess-primary-home',
  worktreeId: folderWorkspaceKey('ws-primary')
}

function RightSidebarBotProbe({ workspaceId }: { workspaceId: string | null }): React.JSX.Element {
  const bot = useRightSidebarBot(workspaceId)
  return <div data-resolved-bot={bot?.id ?? 'none'} />
}

describe('Module 1 guards (B-02, M-02, M-05)', () => {
  beforeEach(() => {
    storeState.activeView = 'terminal'
    storeState.activeWorktreeId = folderWorkspaceKey('ws-primary')
    storeState.primaryBotId = 'bot-primary'
    ownershipState.thisWindowKey = 'main'
    ownershipState.claims = []
    claimWindowItemMock.mockReset()
    selectInOwnerWindowMock.mockReset()
    activateTabMock.mockReset()
    setActiveWorktreeMock.mockReset()
    usePrimaryConsoleSnapshotMock.mockReset()
    usePrimaryConsoleSnapshotMock.mockReturnValue({
      context: {
        lastRotationSummary: {
          rotatedAt: 1,
          preservedRulesCount: 1,
          activeTasks: ['Primary task'],
          recentHighlights: []
        }
      },
      bots: [],
      deferredComposingNoticeCount: 0
    })
    clearInspectedRightSidebarBot()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ownership: { select: vi.fn() },
        runtime: { call: vi.fn() }
      }
    })
  })

  afterEach(() => {
    cleanup()
    clearInspectedRightSidebarBot()
  })

  it('B-02: inspects sub-bot ONLY on Primary Bot terminal view and never hijacks Git worktrees or non-terminal views', () => {
    setInspectedRightSidebarBot({ botId: 'bot-worker', hostId: LOCAL_EXECUTION_HOST_ID })

    // On Primary Bot terminal view -> resolves inspected sub-bot
    const { rerender } = render(
      <RightSidebarBotProbe workspaceId={folderWorkspaceKey('ws-primary')} />
    )
    expect(document.querySelector('[data-resolved-bot="bot-worker"]')).toBeTruthy()

    // On a Git worktree (null or non-folder workspace) -> MUST return null, never inspected sub-bot
    rerender(<RightSidebarBotProbe workspaceId={null} />)
    expect(document.querySelector('[data-resolved-bot="none"]')).toBeTruthy()

    rerender(<RightSidebarBotProbe workspaceId="git-worktree-123" />)
    expect(document.querySelector('[data-resolved-bot="none"]')).toBeTruthy()

    // Store transition away from Primary Bot workspace auto-clears inspected sub-bot
    storeState.activeWorktreeId = 'git-worktree-123'
    expect(isPrimaryBotWorkspaceActive(storeState as never)).toBe(false)
    for (const sub of storeState.subscribers) {
      sub(storeState, storeState)
    }
    expect(getInspectedRightSidebarBotRef()).toBeNull()
  })

  it('M-02: NativeChatCompactionNotice does NOT poll primary console or inject cross-bot summary on non-primary repo chats', () => {
    render(
      <NativeChatVisualOwnerContext.Provider value={REPO_VISUAL_OWNER}>
        <NativeChatCompactionNotice look={{ kind: 'compaction', failure: null }} />
      </NativeChatVisualOwnerContext.Provider>
    )
    expect(usePrimaryConsoleSnapshotMock).not.toHaveBeenCalled()
    expect(document.querySelector('[data-organized-divider-toggle]')).toBeNull()

    cleanup()

    render(
      <NativeChatVisualOwnerContext.Provider value={PRIMARY_VISUAL_OWNER}>
        <NativeChatCompactionNotice look={{ kind: 'compaction', failure: null }} />
      </NativeChatVisualOwnerContext.Provider>
    )
    expect(usePrimaryConsoleSnapshotMock).toHaveBeenCalledWith('sess-primary-home')
    expect(document.querySelector('[data-organized-divider-toggle]')).toBeTruthy()
  })

  it('M-05: avoids nested window spawn when already in target bot window and passes chatId tab to existing or newly opened windows', async () => {
    const targetTabId = structuredAgentSessionHostTabId('chat-delegated-9')

    // Case 1: Already inside the sub-bot's standalone window -> activates chat in place, never claims a new window
    ownershipState.thisWindowKey = 'win-bot-worker'
    ownershipState.claims = [
      {
        windowKey: 'win-bot-worker',
        claims: [{ kind: 'bot', botId: 'bot-worker', hostId: LOCAL_EXECUTION_HOST_ID }]
      }
    ]
    activateTabMock.mockReturnValue(true)
    const inPlace = await openBotStandaloneWindow({ bot: subBot, chatId: 'chat-delegated-9' })
    expect(inPlace.mode).toBe('focused-existing-window')
    expect(claimWindowItemMock).not.toHaveBeenCalled()
    expect(activateTabMock).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: targetTabId, sessionId: 'chat-delegated-9' })
    )

    // Case 2: Another window owns this bot -> focuses it and passes exact targetTabId
    ownershipState.thisWindowKey = 'main'
    selectInOwnerWindowMock.mockReturnValue(true)
    const focused = await openBotStandaloneWindow({ bot: subBot, chatId: 'chat-delegated-9' })
    expect(focused.mode).toBe('focused-existing-window')
    expect(selectInOwnerWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceKey: folderWorkspaceKey('ws-worker') }),
      targetTabId
    )

    // Case 3: New standalone window -> claims new window AND routes targetTabId selection
    ownershipState.claims = []
    selectInOwnerWindowMock.mockReset()
    claimWindowItemMock.mockResolvedValue({ ok: true })
    const opened = await openBotStandaloneWindow({ bot: subBot, chatId: 'chat-delegated-9' })
    expect(opened.mode).toBe('opened-electron-window')
    expect(selectInOwnerWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceKey: folderWorkspaceKey('ws-worker') }),
      targetTabId
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
