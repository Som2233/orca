import { dropInBotFolders, useBotFolderDrag, type FolderDrag } from './use-bot-folder-drag'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import {
  claimWindowItem,
  currentWindowKey,
  isMainWindow,
  ownerWindowKeyOfWorkspace,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  applyPinnedOrderUpdates,
  BOT_SIDEBAR_PINNED_DRAG_BUCKET,
  BOT_SIDEBAR_PINNED_DRAG_PARENT_ID,
  getBotSidebarDragDomains
} from '../../../../shared/bots/bot-sidebar-pin'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const EMPTY_PINNED_IDS: readonly string[] = []

export function useBotSidebarReorder(
  entries: readonly BotSidebarSelectionEntry[],
  listRef: React.RefObject<HTMLDivElement | null>,
  canReorder: boolean,
  folderDrag?: FolderDrag,
  canReorderPinned = canReorder,
  primaryEntryKey?: string | null
) {
  const pinnedBotIds = useAppStoreKey('pinnedBotIds') ?? EMPTY_PINNED_IDS
  const reorderableEntries = useMemo(
    () => (primaryEntryKey ? entries.filter(({ id }) => id !== primaryEntryKey) : entries),
    [entries, primaryEntryKey]
  )
  const dragDomains = useMemo(
    () => getBotSidebarDragDomains(reorderableEntries, pinnedBotIds),
    [reorderableEntries, pinnedBotIds]
  )
  const pinnedStateRef = useRef({ all: pinnedBotIds, visible: dragDomains.pinnedIds })
  useLayoutEffect(() => {
    pinnedStateRef.current = { all: pinnedBotIds, visible: dragDomains.pinnedIds }
  }, [pinnedBotIds, dragDomains.pinnedIds])
  const pendingPinnedSlotsRef = useRef<Map<string, number> | null>(null)
  const botIdsByBucket = useMemo(() => {
    const buckets = new Map<string, string[]>([
      [ROOT_PROJECT_GROUP_HEADER_BUCKET, canReorder ? dragDomains.unpinnedIds : []]
    ])
    if (canReorderPinned && dragDomains.pinnedIds.length > 0) {
      buckets.set(BOT_SIDEBAR_PINNED_DRAG_BUCKET, dragDomains.pinnedIds)
    }
    return buckets
  }, [canReorder, canReorderPinned, dragDomains])
  const dragSlotById = useMemo(() => {
    const slots = new Map<string, { bucketKey: string; index: number }>()
    dragDomains.pinnedIds.forEach((id, index) =>
      slots.set(id, { bucketKey: BOT_SIDEBAR_PINNED_DRAG_BUCKET, index })
    )
    dragDomains.unpinnedIds.forEach((id, index) =>
      slots.set(id, { bucketKey: ROOT_PROJECT_GROUP_HEADER_BUCKET, index })
    )
    return slots
  }, [dragDomains])
  const folders = folderDrag?.layout.folders
  const dragItemById = useMemo(() => {
    const items = new Map<string, ProjectGroupHeaderDragItem>()
    if (dragDomains.pinnedIds.length > 0) {
      items.set(BOT_SIDEBAR_PINNED_DRAG_PARENT_ID, { parentGroupId: null, tabOrder: -1 })
    }
    const pinnedIndexById = new Map(dragDomains.pinnedIds.map((id, index) => [id, index]))
    for (const entry of reorderableEntries) {
      const pinnedIndex = pinnedIndexById.get(entry.id)
      // An entry never placed takes no order, so the first drop writes one for every entry.
      items.set(
        entry.id,
        pinnedIndex !== undefined
          ? { parentGroupId: BOT_SIDEBAR_PINNED_DRAG_PARENT_ID, tabOrder: pinnedIndex }
          : {
              parentGroupId: null,
              tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
            }
      )
    }
    for (const folder of folders ?? []) {
      items.set(`folder:${folder.id}`, { parentGroupId: null, tabOrder: -1 })
    }
    return items
  }, [reorderableEntries, folders, dragDomains])
  const commitOrder = useCallback(
    (id: string, sidebarOrder: number) => {
      if (id === primaryEntryKey) {
        return
      }
      if (dragDomains.pinnedSet.has(id)) {
        let pending = pendingPinnedSlotsRef.current
        if (!pending) {
          pending = new Map<string, number>()
          pendingPinnedSlotsRef.current = pending
          queueMicrotask(() => {
            const updates = pendingPinnedSlotsRef.current
            pendingPinnedSlotsRef.current = null
            if (!updates || updates.size === 0) {
              return
            }
            const { all, visible } = pinnedStateRef.current
            appStoreActions.setPinnedBotIds(applyPinnedOrderUpdates(all, visible, updates))
          })
        }
        pending.set(id, sidebarOrder)
        return
      }
      const entry = entries.find((candidate) => candidate.id === id)
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (
        !entry ||
        readBotHostState((entry.kind === 'bot' ? entry.bot : entry.group).hostId) !== 'live'
      ) {
        return
      }
      const saved =
        entry.kind === 'group'
          ? callBotRpc(entry.group, 'bots.groups.reorder', {
              groupId: entry.group.id,
              sidebarOrder
            })
          : updateBot(entry.bot, { sidebarOrder })
      saved.catch((error: unknown) => toast.error(botErrorMessage(error)))
    },
    [dragDomains.pinnedSet, entries, primaryEntryKey]
  )
  function outside(event: PointerEvent, id: string) {
    return dropOutsideWindow(event, (target, dropPoint) => {
      const entry = entries.find((candidate) => candidate.id === id)
      if (entry?.kind !== 'bot' || readBotHostState(entry.bot.hostId) !== 'live') {
        return
      }
      const { bot, home } = entry
      const claim: BotWindowClaim = {
        kind: 'bot',
        hostId: bot.hostId,
        homeWorkspaceKey: folderWorkspaceKey(home.id),
        botId: bot.id
      }
      if (ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, claim.hostId) !== currentWindowKey()) {
        return
      }
      if (target === null && isMainWindow()) {
        return claimWindowItem(claim, 'new-window', { dropPoint })
      }
      if (target === MAIN_WINDOW_KEY && !isMainWindow()) {
        return releaseWindowItem(currentWindowKey(), claim)
      }
      return undefined
    })
  }

  const [batch, setBatch] = useState<{ keys: string[]; clearSelection?: () => void }>({ keys: [] })
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: botIdsByBucket,
    projectGroupById: dragItemById,
    onCommitProjectGroupTabOrder:
      !folderDrag && canReorder
        ? commitOrder
        : !folderDrag && canReorderPinned
          ? (id, order) => {
              if (dragDomains.pinnedSet.has(id)) {
                commitOrder(id, order)
              }
            }
          : () => {},
    onWindowDrop:
      folderDrag || window.api?.ownership?.dropTarget
        ? (event, id) => {
            if (folderDrag) {
              if (
                !id.startsWith('folder:') &&
                window.api?.ownership?.dropTarget &&
                outside(event, id)
              ) {
                return true
              }
              if (dragDomains.pinnedSet.has(id)) {
                dropInBotFolders(
                  event,
                  id,
                  listRef.current,
                  folderDrag,
                  [id],
                  canReorder,
                  pinnedStateRef.current,
                  primaryEntryKey
                )
                return true
              }
              const keys = batch.keys.filter(
                (key) => key !== primaryEntryKey && !dragDomains.pinnedSet.has(key)
              )
              if (
                batch.clearSelection &&
                keys.length > 0 &&
                keys.every((key) => dragItemById.has(key))
              ) {
                dropInBotFolders(
                  event,
                  id,
                  listRef.current,
                  { ...folderDrag, clearSelection: batch.clearSelection },
                  keys,
                  canReorder,
                  pinnedStateRef.current,
                  primaryEntryKey
                )
              }
              return true
            }
            return outside(event, id)
          }
        : undefined,
    getScrollContainer: () => listRef.current
  })
  useBotFolderDrag(
    listRef,
    folderDrag ? drag.state.draggingGroupId : null,
    drag.sessionRef,
    canReorder,
    dragDomains.pinnedSet,
    primaryEntryKey
  )
  function onHandlePointerDown(event: React.PointerEvent<HTMLElement>, id: string) {
    if (id === primaryEntryKey) {
      return
    }
    const isPinned = dragDomains.pinnedSet.has(id)
    const selected = folderDrag?.selectedEntries
    const keys = (
      isPinned
        ? [id]
        : selected?.some((entry) => entry.id === id)
          ? selected
              .filter((entry) => !dragDomains.pinnedSet.has(entry.id))
              .map((entry) => entry.id)
          : [id]
    ).filter((key) => key !== primaryEntryKey)
    if (keys.length === 0) {
      return
    }
    const session = drag.onHandlePointerDown(event, id, keys.length, listRef.current)
    if (session) {
      setBatch({ keys, clearSelection: isPinned ? undefined : folderDrag?.clearSelection })
    }
  }
  const offsets =
    !folderDrag && (canReorder || canReorderPinned) ? drag.state.previewOffsetsById : undefined
  const draggingId = drag.state.draggingGroupId
  function entryDragFor(id: string, fallbackIndex: number): BotSidebarEntryDrag {
    const slot = dragSlotById.get(id)
    return {
      index: slot?.index ?? fallbackIndex,
      bucketKey: slot?.bucketKey,
      dragging: draggingId === id,
      settling: draggingId !== null,
      offset: offsets?.get(id) ?? 0,
      onPointerDown: (event) => onHandlePointerDown(event, id)
    }
  }
  return {
    state: drag.state,
    draggedKeys: batch.keys,
    onHandlePointerDown,
    dragSlotById,
    entryDragFor,
    offsets
  }
}
