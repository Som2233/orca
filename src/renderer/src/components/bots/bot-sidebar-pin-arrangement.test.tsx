// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { hydrateBotSidebarState } from '@/store/slices/ui/ui-slice-bot-sidebar-hydration'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarSortBy
} from '../../../../shared/bots/bot-sidebar-view'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import { useBotSidebarArrangement, type BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

const makeGroup = (id: string, name: string, createdAt: number): BotGroup => ({
  id,
  name,
  hostId: 'local',
  revision: 1,
  createdAt,
  folder: id,
  folderWorkspaceId: `home-${id}`,
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'bot-a', sessionId: `room-${id}` }]
})

describe('bot sidebar pinning integration with arrangement and UI store', () => {
  const uiSet = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    uiSet.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...window.api,
        ui: {
          ...window.api?.ui,
          set: uiSet
        }
      }
    })
    useAppStore.setState({
      botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
      pinnedBotIds: []
    })
  })

  it('keeps pinned bots and groups on top across all sort modes and restores upstream order when unpinned', () => {
    const entries = [
      {
        kind: 'bot' as const,
        id: 'local/bot-alpha',
        bot: makeTestBot({ id: 'bot-alpha', name: 'Alpha', hostId: 'local', createdAt: 1000 }),
        home: makeFolderWorkspace({ id: 'home-alpha' })
      },
      {
        kind: 'bot' as const,
        id: 'local/bot-charlie',
        bot: makeTestBot({ id: 'bot-charlie', name: 'Charlie', hostId: 'local', createdAt: 3000 }),
        home: makeFolderWorkspace({ id: 'home-charlie', isUnread: true })
      },
      {
        kind: 'group' as const,
        id: 'local/group-beta',
        group: makeGroup('group-beta', 'Beta Team', 2000),
        home: makeFolderWorkspace({ id: 'home-beta' })
      }
    ]
    const quiet: BotHomeWorkersEntry = { own: 'inactive', workers: [], workerStatuses: [] }
    const homeWorkers = entries.map(() => quiet)
    const { result, rerender } = renderHook(() =>
      useBotSidebarArrangement(entries, homeWorkers, new Set(), new Map())
    )

    // Zero-state matches upstream Manual order.
    expect(result.current.map(({ id }) => id)).toEqual([
      'local/bot-alpha',
      'local/bot-charlie',
      'local/group-beta'
    ])

    // Pin group first, then Alpha -> pinned order is [group-beta, bot-alpha].
    act(() => {
      useAppStore.getState().togglePinnedBotId('local/group-beta')
      useAppStore.getState().togglePinnedBotId('local/bot-alpha')
    })
    expect(uiSet).toHaveBeenLastCalledWith({
      pinnedBotIds: ['local/group-beta', 'local/bot-alpha']
    })

    const modes: BotSidebarSortBy[] = ['manual', 'smart', 'recent', 'name']
    for (const sortBy of modes) {
      act(() => {
        useAppStore.setState({
          botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy }
        })
      })
      rerender()
      expect(result.current.map(({ id }) => id)).toEqual([
        'local/group-beta',
        'local/bot-alpha',
        'local/bot-charlie'
      ])
    }

    // Unpinning both restores Name sort order (Alpha, Beta Team, Charlie).
    act(() => {
      useAppStore.getState().setPinnedBotIds([])
    })
    expect(result.current.map(({ id }) => id)).toEqual([
      'local/bot-alpha',
      'local/group-beta',
      'local/bot-charlie'
    ])
  })

  it('hydrates pinnedBotIds with safe fallback and deduplication', () => {
    const base = getDefaultUIState()
    expect(hydrateBotSidebarState(base, {}).pinnedBotIds).toEqual([])
    expect(
      hydrateBotSidebarState(
        {
          ...base,
          pinnedBotIds: ['local/bot-1', 'local/bot-2', 'local/bot-1', '   ']
        },
        {}
      ).pinnedBotIds
    ).toEqual(['local/bot-1', 'local/bot-2'])
  })
})
