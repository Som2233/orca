// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { setCurrentGlobalComposingStateForTests } from '@/hooks/useGlobalUserComposing'
import {
  clearComposingDeferredReminders,
  EMPTY_PRIMARY_CONSOLE_STATUS,
  notifyComposingDeferredReminder,
  setPrimaryConsoleSnapshotForTests
} from './primary-console-client'
import { BotActiveWorkSection } from './BotActiveWorkSection'
import {
  closeStandaloneBotModal,
  getStandaloneBotModalState,
  openBotStandaloneWindow
} from './open-bot-standalone-window'
import { PrimaryContextSpaceCapsule } from '../native-chat/pane/actions/PrimaryContextSpaceCapsule'
import { NativeChatOrganizedDivider } from '../native-chat/messages/notices/NativeChatOrganizedDivider'
import { NativeChatComposingHint } from '../native-chat/composer/tray/NativeChatComposingHint'

const rpcMock = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcMock(...args)
}))

const sampleBot: Bot = {
  id: 'bot-worker-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Worker Assistant',
  folderWorkspaceId: 'folder-worker-1',
  chatSessionId: 'chat-worker-1',
  agent: 'claude',
  paused: false
} as Bot

describe('Module 1 Primary Console UI components', () => {
  beforeEach(() => {
    rpcMock.mockReset()
    rpcMock.mockResolvedValue(EMPTY_PRIMARY_CONSOLE_STATUS)
    setPrimaryConsoleSnapshotForTests(EMPTY_PRIMARY_CONSOLE_STATUS)
    clearComposingDeferredReminders()
    closeStandaloneBotModal()
    setCurrentGlobalComposingStateForTests({
      active: false,
      surfaces: [],
      lastKeystrokeAt: null,
      updatedAt: 0
    })
  })

  afterEach(() => {
    closeStandaloneBotModal()
    clearComposingDeferredReminders()
  })

  it('renders BotActiveWorkSection cards including amber verification state and opens fallback modal when desktop ownership API is absent', async () => {
    render(
      <BotActiveWorkSection
        bot={sampleBot}
        tasks={[
          {
            id: 'task-1',
            askId: 'ask-1',
            dispatchId: 'disp-1',
            chatId: 'chat-worker-1',
            title: '整理用户调研报告',
            delegatedByPrimary: true,
            startedAt: Date.now() - 180_000,
            state: 'working',
            progressText: '正在汇总最后两节内容',
            needsVerification: false
          },
          {
            id: 'task-2',
            askId: 'ask-2',
            dispatchId: 'disp-2',
            chatId: 'chat-worker-2',
            title: '同步外部账号草稿',
            delegatedByPrimary: true,
            startedAt: Date.now() - 60_000,
            state: 'auth_challenge',
            progressText: null,
            needsVerification: true
          }
        ]}
      />
    )

    expect(screen.getByText('整理用户调研报告')).toBeInTheDocument()
    expect(screen.getByText('正在汇总最后两节内容')).toBeInTheDocument()
    const verifyCard = document.querySelector('[data-bot-active-work-card="task-2"]')
    expect(verifyCard).toHaveAttribute('data-needs-verification', 'true')

    const openBtn = document.querySelector(
      '[data-bot-open-standalone-window="task-2"]'
    ) as HTMLButtonElement
    fireEvent.click(openBtn)
    await waitFor(() => {
      expect(getStandaloneBotModalState()?.bot.id).toBe('bot-worker-1')
      expect(getStandaloneBotModalState()?.needsVerification).toBe(true)
    })
  })

  it('openBotStandaloneWindow falls back cleanly to modal when multi-window API is unavailable', async () => {
    const outcome = await openBotStandaloneWindow({
      bot: sampleBot,
      chatId: 'chat-worker-1',
      taskTitle: '执行巡检任务'
    })
    expect(outcome.mode).toBe('opened-fallback-modal')
    expect(getStandaloneBotModalState()?.taskTitle).toBe('执行巡检任务')
  })

  it('PrimaryContextSpaceCapsule turns amber at >= 75% and triggers harness.console.rotateContext', async () => {
    const loadedSnapshot = {
      context: {
        sessionId: 'sess-primary-1',
        estimatedTokens: 36_000,
        thresholdTokens: 45_000,
        usagePercent: 80,
        turnCount: 16,
        maxTurns: 25,
        autoOrganizeEnabled: true,
        rulesPreserved: true,
        activeDelegationsCount: 2,
        lastRotationSummary: null
      },
      bots: [],
      deferredComposingNoticeCount: 0
    }
    setPrimaryConsoleSnapshotForTests(loadedSnapshot)
    rpcMock.mockImplementation(async (_target, method) => {
      if (method === 'harness.console.rotateContext') {
        return {
          rotated: true,
          rootSessionId: 'sess-primary-1',
          childSessionId: 'sess-primary-1',
          abortedReason: null,
          summary: {
            rotatedAt: Date.now(),
            preservedRulesCount: 2,
            activeTasks: ['整理周报'],
            recentHighlights: ['确认本周排期']
          }
        }
      }
      return loadedSnapshot
    })

    render(<PrimaryContextSpaceCapsule sessionId="sess-primary-1" />)
    const capsule = document.querySelector(
      '[data-primary-context-space-capsule]'
    ) as HTMLButtonElement
    expect(capsule).toHaveAttribute('data-high-usage', 'true')
    expect(capsule.textContent).toContain('80%')

    fireEvent.click(capsule)
    const organizeBtn = await screen.findByRole('button', {
      name: /Organize conversation now|立即整理对话/i
    })
    fireEvent.click(organizeBtn)

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith({ kind: 'local' }, 'harness.console.rotateContext', {
        sessionId: 'sess-primary-1'
      })
    })
  })

  it('NativeChatOrganizedDivider expands to show preserved rules, active tasks, and highlights', () => {
    render(
      <NativeChatOrganizedDivider
        summary={{
          rotatedAt: Date.now(),
          preservedRulesCount: 3,
          activeTasks: ['跟进前端发布检查'],
          recentHighlights: ['锁定三个核心页面布局']
        }}
      />
    )
    expect(document.querySelector('[data-organized-divider-details]')).toBeNull()
    const toggle = document.querySelector('[data-organized-divider-toggle]') as HTMLButtonElement
    fireEvent.click(toggle)
    expect(document.querySelector('[data-organized-divider-details]')).not.toBeNull()
    expect(screen.getByText('跟进前端发布检查')).toBeInTheDocument()
    expect(screen.getByText('锁定三个核心页面布局')).toBeInTheDocument()
  })

  it('NativeChatComposingHint renders 0-height when idle and appears only while typing with deferred reminders', () => {
    const { container, rerender } = render(<NativeChatComposingHint />)
    expect(container.firstChild).toBeNull()

    setCurrentGlobalComposingStateForTests({
      active: true,
      surfaces: ['chat_input'],
      lastKeystrokeAt: Date.now(),
      updatedAt: Date.now()
    })
    notifyComposingDeferredReminder()

    rerender(<NativeChatComposingHint />)
    // Dispatch a DOM input event so the hook synchronizes from the test composing state.
    fireEvent.input(document.body)
    expect(document.querySelector('[data-native-chat-composing-hint]')).not.toBeNull()
  })
})
