import { useLayoutEffect, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { saveFolders } from './bot-folder-storage'
import { resolveBotFolderDropTarget } from './bot-folder-drop-target'
import { isBotPin, moveBotPin, stillDrops, type PinRelease } from './bot-pins'
import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'
import { applyFolderReorderDrop, manualDropBase, type DropOrder } from './bot-folder-reorder-drop'
import { planFolderDrop } from './bot-folder-drop-plan'
import { captureBotSortSwitchGuard, switchBotSortToManualAfterDrop } from './bot-manual-sort-switch'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  /** The entries a drop may place, also those in other windows, so it keeps their places. */
  order: readonly string[]
  visibleEntries: readonly Entry[]
  selectedEntries: readonly Entry[]
  clearSelection: () => void
}

export { resolveBotFolderDropTarget }

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  manual: boolean,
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
      const target = resolveBotFolderDropTarget(list, pointer, id, manual, primaryEntryKey)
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
  }, [id, listRef, manual, primaryEntryKey, sessionRef])
}

function restoreFolderLayout(before: FolderLayout, after: FolderLayout): () => Promise<boolean> {
  const afterSignature = JSON.stringify(after)
  return async () => {
    let skipped = false
    const saved = await saveFolders((current) => {
      if (JSON.stringify(current) !== afterSignature) {
        skipped = true
        return current
      }
      return before
    })
    return saved || skipped
  }
}

function dropOrder({ layout, order, visibleEntries }: FolderDrag): DropOrder {
  const partial = isSecondaryAppWindow()
  const folders = partial ? layout.folders.map(({ id }) => `folder:${id}`) : []
  return {
    savedOrder: order,
    visibleOrder: [...folders, ...visibleEntries.map(({ id }) => id)],
    partial
  }
}

export function dropInBotFolders(
  event: PointerEvent,
  id: string,
  list: HTMLElement | null,
  drag: FolderDrag | undefined,
  keys: readonly string[],
  canReorder: boolean,
  manual: boolean,
  pins: readonly string[] = [],
  primaryEntryKey?: string | null
): void {
  if (!list || (primaryEntryKey && id === primaryEntryKey)) {
    return
  }
  const target = resolveBotFolderDropTarget(list, event, id, canReorder, primaryEntryKey)
  if (!target) {
    return
  }
  if (target.relativeTo && isBotPin(id)) {
    const rest = pins.filter((key) => key !== id)
    moveBotPin(pins, id, rest.indexOf(target.relativeTo) + Number(target.after))
    return
  }
  if (!drag) {
    return
  }
  if (id.startsWith('folder:')) {
    const { relativeTo, after } = target
    if (relativeTo && after !== undefined) {
      const sortGuard = captureBotSortSwitchGuard()
      let switched = false
      let beforeLayout: FolderLayout | null = null
      let afterLayout: FolderLayout | null = null
      void saveFolders((layout) => {
        if (isBotPin(id) || isBotPin(relativeTo)) {
          return layout
        }
        const result = applyFolderReorderDrop(layout, id, relativeTo, after, {
          manual,
          ...dropOrder(drag)
        })
        switched = result.switchesToManual
        beforeLayout = layout
        afterLayout = result.layout
        return result.layout
      }).then(
        (saved) => {
          const canSwitch = sortGuard.shouldSwitch()
          sortGuard.release()
          if (saved && switched && canSwitch && beforeLayout && afterLayout) {
            switchBotSortToManualAfterDrop({
              onRestore: restoreFolderLayout(beforeLayout, afterLayout)
            })
          }
        },
        () => sortGuard.release()
      )
    }
    return
  }
  if (
    target.relativeTo &&
    (keys.includes(target.relativeTo) || (primaryEntryKey && target.relativeTo === primaryEntryKey))
  ) {
    return
  }
  const movableKeys = primaryEntryKey ? keys.filter((key) => key !== primaryEntryKey) : keys
  if (movableKeys.length === 0) {
    return
  }
  saveFolderDrop(target, drag, movableKeys, manual)
}

export function saveFolderDrop(
  target: Parameters<typeof planFolderDrop>[1],
  drag: FolderDrag,
  keys: readonly string[],
  manual: boolean,
  release: PinRelease = { target, keys, grabbedId: keys[0]!, direct: true }
): void {
  const sortGuard = captureBotSortSwitchGuard()
  let switchesToManual = false
  let beforeLayout: FolderLayout | null = null
  let afterLayout: FolderLayout | null = null
  void saveFolders((layout) => {
    if (!stillDrops(release, { target, keys })) {
      return layout
    }
    const plan = planFolderDrop(layout, target, keys, manual)
    switchesToManual = plan.switchesToManual
    const { base, order } = switchesToManual
      ? manualDropBase(layout, dropOrder(drag))
      : { base: layout, order: drag.order }
    const moved = moveToFolder(base, keys, plan.place, order)
    if (moved === base) {
      switchesToManual = false
      return layout
    }
    beforeLayout = layout
    afterLayout = moved
    return moved
  }).then(
    (saved) => {
      const canSwitch = sortGuard.shouldSwitch()
      sortGuard.release()
      if (saved) {
        drag.clearSelection()
        if (switchesToManual && canSwitch && beforeLayout && afterLayout) {
          switchBotSortToManualAfterDrop({
            onRestore: restoreFolderLayout(beforeLayout, afterLayout)
          })
        }
      }
    },
    () => sortGuard.release()
  )
}
