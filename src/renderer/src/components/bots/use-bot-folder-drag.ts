import { useLayoutEffect, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { appStoreActions } from '@/store/actions'
import { isCrossGroupBotDrag, reorderPinnedBotIds } from '../../../../shared/bots/bot-sidebar-pin'
import { saveFolders } from './bot-folder-storage'
import { moveToFolder, reorderFolder, type FolderLayout } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  savedEntries: readonly Entry[]
  selectedEntries: readonly Entry[]
  clearSelection: () => void
}

export function resolveBotFolderDropTarget(
  list: HTMLElement,
  point: { clientX: number; clientY: number },
  dragId: string,
  manual: boolean,
  pinnedSet?: ReadonlySet<string>,
  primaryEntryKey?: string | null
) {
  if (primaryEntryKey && dragId === primaryEntryKey) {
    return null
  }
  const draggingPinned = pinnedSet?.has(dragId) === true
  const el = document.elementFromPoint(point.clientX, point.clientY)
  const rootTarget = el?.closest<HTMLElement>(
    '[data-sidebar-section-header="bots"],[data-bot-no-folder]'
  )
  const folderDrag = dragId.startsWith('folder:')
  if (folderDrag) {
    const row = el?.closest<HTMLElement>('[data-bot-folder],[data-bot-parent-folder]')
    const folder = row?.dataset.botFolder ?? row?.dataset.botParentFolder
    if (!row || !folder || !list.contains(row) || dragId === `folder:${folder}`) {
      return null
    }
    const source = list.querySelector(`[data-bot-folder="${CSS.escape(dragId.slice(7))}"]`)
    if (!source) {
      return null
    }
    // Reordering past an expanded folder moves past its members too.
    const after = Boolean(source.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
    const key = CSS.escape(folder)
    const rows = list.querySelectorAll<HTMLElement>(
      `[data-bot-folder="${key}"],[data-bot-parent-folder="${key}"]`
    )
    return { element: rows[after ? rows.length - 1 : 0] ?? row, folder, after }
  }
  if (rootTarget) {
    return draggingPinned ? null : { element: rootTarget, folder: null }
  }
  const element = el?.closest<HTMLElement>('[data-bot-folder],[data-bot-sidebar-entry]')
  if (!element || !list.contains(element)) {
    return null
  }
  const folder = element.dataset.botFolder
  if (folder) {
    return draggingPinned ? null : { element, folder }
  }
  const relativeTo = element.dataset.botSidebarEntry
  if (!relativeTo || relativeTo === dragId || (primaryEntryKey && relativeTo === primaryEntryKey)) {
    return null
  }
  if (pinnedSet && isCrossGroupBotDrag(dragId, relativeTo, pinnedSet)) {
    return null
  }
  if (!manual && !draggingPinned) {
    const parent = element.closest<HTMLElement>('[data-bot-parent-folder]')?.dataset.botParentFolder
    if (!parent) {
      return null
    }
    const header = list.querySelector<HTMLElement>(`[data-bot-folder="${CSS.escape(parent)}"]`)
    return { element: header ?? element, folder: parent }
  }
  const rect = element.getBoundingClientRect()
  return { element, relativeTo, after: point.clientY > rect.top + rect.height / 2 }
}

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  manual: boolean,
  pinnedSet?: ReadonlySet<string>,
  primaryEntryKey?: string | null
) {
  useLayoutEffect(() => {
    const list = listRef.current
    const session = sessionRef.current
    if (!list || !id || !session) {
      return
    }
    let marked: HTMLElement | undefined
    let pointer: PointerEvent | null = null
    let frame: number | undefined
    function scheduleDraw() {
      if (frame === undefined) {
        frame = requestAnimationFrame(draw)
      }
    }
    function draw() {
      frame = undefined
      if (!list || !id || !pointer) {
        return
      }
      const target = resolveBotFolderDropTarget(
        list,
        pointer,
        id,
        manual,
        pinnedSet,
        primaryEntryKey
      )
      const position = target?.after === undefined ? 'inside' : target.after ? 'after' : 'before'
      if (marked && marked === target?.element && marked.dataset.botFolderDrop === position) {
        return
      }
      marked?.removeAttribute('data-bot-folder-drop')
      marked = target?.element
      if (target) {
        target.element.dataset.botFolderDrop = position
      }
    }
    function move(event: PointerEvent) {
      if (session && matchesDragPointerMove(session, event)) {
        pointer = event
        scheduleDraw()
      }
    }
    function release(event: PointerEvent) {
      if (session && matchesDragPointerEnd(session, event)) {
        if (frame !== undefined) {
          cancelAnimationFrame(frame)
        }
        pointer = event
        draw()
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release, true)
    list.addEventListener('scroll', scheduleDraw)
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
      marked?.removeAttribute('data-bot-folder-drop')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release, true)
      list.removeEventListener('scroll', scheduleDraw)
    }
  }, [id, listRef, manual, pinnedSet, primaryEntryKey, sessionRef])
}

export function dropInBotFolders(
  event: PointerEvent,
  id: string,
  list: HTMLElement | null,
  drag: FolderDrag,
  keys: readonly string[],
  manual: boolean,
  pinnedState?: { all: readonly string[]; visible: readonly string[] },
  primaryEntryKey?: string | null
): void {
  if (!list) {
    return
  }
  const pinnedSet = pinnedState?.visible.length ? new Set(pinnedState.visible) : undefined
  const target = resolveBotFolderDropTarget(list, event, id, manual, pinnedSet, primaryEntryKey)
  if (!target) {
    return
  }
  if (pinnedSet?.has(id) && pinnedState) {
    if (!target.relativeTo || !pinnedSet.has(target.relativeTo)) {
      return
    }
    const targetIndex = pinnedState.visible.indexOf(target.relativeTo)
    if (targetIndex === -1) {
      return
    }
    const dropIndex = targetIndex + (target.after ? 1 : 0)
    appStoreActions.setPinnedBotIds(
      reorderPinnedBotIds(pinnedState.all, id, dropIndex, pinnedState.visible)
    )
    return
  }
  if (id.startsWith('folder:')) {
    const { folder: to, after } = target
    if (to && after !== undefined) {
      void saveFolders((layout) => reorderFolder(layout, id.slice(7), to, after))
    }
    return
  }
  const movableKeys = keys.filter((key) => key !== primaryEntryKey && !pinnedSet?.has(key))
  if (movableKeys.length === 0) {
    return
  }
  const { relativeTo, after } = target
  if (relativeTo && (movableKeys.includes(relativeTo) || relativeTo === primaryEntryKey)) {
    return
  }
  const folder =
    target.folder ??
    drag.layout.folders.find((f) => relativeTo && f.keys.includes(relativeTo))?.id ??
    null
  void saveFolders((layout) =>
    moveToFolder(
      layout,
      movableKeys,
      { folder, relativeTo, after },
      drag.savedEntries.map((e) => e.id)
    )
  ).then((saved) => {
    if (saved) {
      drag.clearSelection()
    }
  })
}
