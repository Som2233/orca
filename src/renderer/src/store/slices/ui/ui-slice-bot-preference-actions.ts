import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../shared/bots/bot-sidebar-view'
import {
  arePinnedBotIdsEqual,
  serializePinnedBotIds,
  togglePinnedBotId,
  unpinBotIds
} from '../../../../../shared/bots/bot-sidebar-pin'
import { normalizePrimaryBotId } from '../../../../../shared/bots/bot-primary'
import { normalizeVisibleExecutionHostIds } from '../../../../../shared/execution-host/execution-host'
import { botChatFoldKey, withBotChatFold } from '../../../../../shared/bots/bot-chat-tree'
import { BOT_ITEM_ACTIVITY_MARKS_MAX } from '../../../../../shared/bots/bot-item-activity-marks'
import { writeBotItemActivityMarks } from './bot-item-activity-marks-write'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'

/** The bot sidebar's persisted preferences: its height, view, chat folds and hidden bot workspaces. */
export function createUiBotPreferenceActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    hideBotCreatedWorkspaces: true,
    setHideBotCreatedWorkspaces: (v) => {
      set({ hideBotCreatedWorkspaces: v })
      window.api.ui.set({ hideBotCreatedWorkspaces: v }).catch(console.error)
    },
    botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
    setBotSidebarView: (patch) => {
      const botSidebarView = { ...get().botSidebarView, ...patch }
      set({ botSidebarView })
      window.api.ui.set({ botSidebarView }).catch(console.error)
    },
    pinnedBotIds: [],
    setPinnedBotIds: (ids) => {
      const pinnedBotIds = serializePinnedBotIds(ids)
      if (arePinnedBotIdsEqual(get().pinnedBotIds ?? [], pinnedBotIds)) {
        return
      }
      set({ pinnedBotIds })
      window.api.ui.set({ pinnedBotIds }).catch(console.error)
    },
    togglePinnedBotId: (id) => {
      const current = get().pinnedBotIds ?? []
      const pinnedBotIds = togglePinnedBotId(current, id)
      if (arePinnedBotIdsEqual(current, pinnedBotIds)) {
        return
      }
      set({ pinnedBotIds })
      window.api.ui.set({ pinnedBotIds }).catch(console.error)
    },
    unpinBotIds: (ids) => {
      const current = get().pinnedBotIds ?? []
      const pinnedBotIds = unpinBotIds(current, ids)
      if (arePinnedBotIdsEqual(current, pinnedBotIds)) {
        return
      }
      set({ pinnedBotIds })
      window.api.ui.set({ pinnedBotIds }).catch(console.error)
    },
    primaryBotId: null,
    setPrimaryBotId: (primaryBotId) => {
      const normalized = normalizePrimaryBotId(primaryBotId)
      set({ primaryBotId: normalized })
      window.api.ui.set({ primaryBotId: normalized }).catch(console.error)
    },
    clearPrimaryBotIdIfMatches: (primaryBotId) => {
      const normalized = normalizePrimaryBotId(primaryBotId)
      if (!normalized || normalizePrimaryBotId(get().primaryBotId) !== normalized) {
        return
      }
      set({ primaryBotId: null })
      window.api.ui.set({ primaryBotId: null }).catch(console.error)
    },
    botsVisibleHostIds: null,
    setBotsVisibleHostIds: (ids) => {
      const botsVisibleHostIds = normalizeVisibleExecutionHostIds(ids)
      set({ botsVisibleHostIds })
      window.api.ui.set({ botsVisibleHostIds }).catch(console.error)
    },
    botChatFolds: {},
    botChatFold: (hostId, botId, chatId) =>
      get().botChatFolds[botChatFoldKey(hostId, botId, chatId)],
    setBotChatFold: (hostId, botId, chatId, fold) => {
      const key = botChatFoldKey(hostId, botId, chatId)
      const botChatFolds = withBotChatFold(get().botChatFolds, key, fold)
      set({ botChatFolds })
      window.api.ui.set({ botChatFolds }).catch(console.error)
    },
    botItemActivityMarks: {},
    applyBotItemActivityMarks: (patch) => {
      const current = get().botItemActivityMarks
      let next: typeof current | null = null
      for (const [key, mark] of Object.entries(patch)) {
        if (mark === null ? !Object.hasOwn(current, key) : current[key] === mark) {
          continue
        }
        next ??= { ...current }
        if (mark === null) {
          delete next[key]
        } else {
          delete next[key]
          next[key] = mark
        }
      }
      if (!next) {
        return
      }
      // Insertion order is last-written order, so overflow drops the marks touched longest ago.
      const keys = Object.keys(next)
      for (let index = 0; index < keys.length - BOT_ITEM_ACTIVITY_MARKS_MAX; index++) {
        delete next[keys[index]]
      }
      set({ botItemActivityMarks: next })
      writeBotItemActivityMarks(next)
    },
    activityMarkSeeds: [],
    addActivityMarkSeed: (key) => {
      const current = get().activityMarkSeeds
      if (current.includes(key)) {
        return
      }
      const activityMarkSeeds = withActivityMarkSeeds(current, [key])
      set({ activityMarkSeeds })
      // Called from sync code paths: a throwing bridge must not break them.
      new Promise<unknown>((resolve) =>
        resolve(window.api.ui.set({ activityMarkSeeds: [...activityMarkSeeds] }))
      ).catch(console.error)
    },
    sidebarBotsHeight: null,
    setSidebarBotsHeight: (height) => {
      const normalized = normalizeSidebarBotsHeight(height)
      window.api.ui.set({ sidebarBotsHeight: normalized }).catch(console.error)
      set({ sidebarBotsHeight: normalized })
    },
    sidebarProjectsFirst: false,
    setSidebarProjectsFirst: (sidebarProjectsFirst) => {
      set({ sidebarProjectsFirst })
      window.api.ui.set({ sidebarProjectsFirst }).catch(console.error)
    }
  }
}
