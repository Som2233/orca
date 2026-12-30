import React from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import { botGroupMemberBots } from '#shared/bots/bot-group-roster'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/bot-group'
import type { FolderReview } from './bot-folder-attention'
import { BotFolderRow, BotPinnedHeader } from './BotFolderRow'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame } from './BotSidebarDragFrame'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import type { BotSidebarEntry } from './BotSidebarEntry'
import type { useBotSidebarList } from './use-bot-sidebar-list'
import type { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import type { BotSidebarRowSelection, BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import type { BotWindowEntryWorkersHandler } from './bot-window-scope'

type EntryComponent = React.ComponentType<React.ComponentProps<typeof BotSidebarEntry>>
type BotEntryProps = React.ComponentProps<typeof BotSidebarEntry>

export function BotSidebarSectionRows({
  list,
  allBots,
  activeGroupId,
  keyboardPreviewKey,
  isActiveHome,
  onOpenBot,
  tabScoped,
  windowScoped = false,
  canReorder,
  canDragFolders,
  drag,
  draggingId,
  recoveryEnabled,
  revealId,
  refForFocus,
  renameProps,
  selectionForEntry,
  onShortcutWorkersChange,
  onReview,
  onEditGroup,
  onDeleteGroup,
  EagerEntry,
  BotEntryWithFallback,
  isBotEntryLoaded,
  getPendingEntry
}: {
  list: ReturnType<typeof useBotSidebarList>
  allBots: readonly Bot[]
  activeGroupId: string | null | undefined
  keyboardPreviewKey: string | undefined
  isActiveHome: (bot: Bot, homeId: string) => boolean
  onOpenBot: () => void
  tabScoped: boolean
  windowScoped?: boolean
  canReorder: boolean
  canDragFolders: boolean
  drag: ReturnType<typeof useBotSidebarReorder>
  draggingId: string | null
  recoveryEnabled: boolean
  revealId: string | undefined
  refForFocus?: (id: string) => React.RefCallback<HTMLDivElement> | undefined
  renameProps: (id: string) => { beginRename?: boolean; onBeginRenameConsumed?: () => void }
  selectionForEntry: (entry: BotSidebarSelectionEntry) => BotSidebarRowSelection
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  onReview: (review: FolderReview, pinned?: boolean) => void
  onEditGroup: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => void
  EagerEntry?: EntryComponent
  BotEntryWithFallback: React.ComponentType<
    BotEntryProps & { fallback: React.ReactNode; recoveryEnabled: boolean }
  >
  isBotEntryLoaded: () => boolean
  getPendingEntry?: () => Promise<unknown> | null
}): React.JSX.Element {
  const { primary, nonPrimaryRows, arranged } = list

  const renderBotRow = (
    entry: Extract<BotSidebarSelectionEntry, { kind: 'bot' }>,
    dragIndex: number | undefined,
    fallback: React.ReactNode,
    previewRef?: React.RefCallback<HTMLDivElement>
  ) => {
    const props: BotEntryProps = {
      bot: entry.bot,
      asks: list.permissions.get(botRefKey(entry.bot))?.length ?? 0,
      home: entry.home,
      rowRef: refForFocus?.(entry.id) ?? previewRef,
      isActive: isActiveHome(entry.bot, entry.home.id),
      isPreviewed: keyboardPreviewKey === entry.id,
      onOpen: onOpenBot,
      dragIndex,
      alwaysExpanded: tabScoped,
      windowScoped,
      ignoreSleepingWorkers: tabScoped,
      onShortcutWorkersChange,
      ...renameProps(entry.id),
      selection: selectionForEntry(entry)
    }
    if (EagerEntry) {
      return <EagerEntry {...props} />
    }
    if (!recoveryEnabled && !isBotEntryLoaded()) {
      return fallback
    }
    return <BotEntryWithFallback fallback={fallback} recoveryEnabled={recoveryEnabled} {...props} />
  }

  return (
    <>
      {primary && primary.kind === 'bot' ? (
        <div data-bot-primary-section="" data-bot-row={primary.id} className="shrink-0">
          {renderBotRow(primary, undefined, null)}
        </div>
      ) : null}
      <BotPinnedHeader list={list} onReview={onReview} />
      {nonPrimaryRows.length > 0 ? (
        <BotSidebarVirtualRows
          gapBefore={list.topCount}
          getPendingEntry={getPendingEntry}
          entries={nonPrimaryRows}
          draggingId={draggingId}
          drag={drag.listDrag}
          revealId={revealId}
          previewId={keyboardPreviewKey}
          renderEntry={(entry, index, fallback, previewRef) => {
            if (entry.kind === 'folder') {
              const onPointerDown = (event: React.PointerEvent<HTMLElement>) =>
                drag.onHandlePointerDown(event, entry.id)
              return (
                <BotFolderRow
                  row={entry}
                  permissions={list.permissions}
                  onReview={onReview}
                  filtered={list.isFolderFiltered(entry.folder.keys)}
                  showFilterHint={arranged.length > 0}
                  dragging={draggingId === entry.id}
                  onPointerDown={canDragFolders ? onPointerDown : undefined}
                />
              )
            }
            const rowRef = refForFocus?.(entry.id) ?? previewRef
            const dragIndex = canReorder ? index - list.topCount : undefined
            const folder = list.folderOf(entry.id)
            const wrap = (child: React.ReactNode) =>
              folder ? (
                <div data-bot-parent-folder={folder.id} className="pl-3">
                  {child}
                </div>
              ) : (
                child
              )
            if (entry.kind === 'group') {
              return wrap(
                <BotSidebarDragFrame id={entry.id} dragIndex={dragIndex} rowRef={rowRef}>
                  <BotGroupRow
                    group={entry.group}
                    home={entry.home}
                    members={botGroupMemberBots(entry.group, allBots)}
                    isActive={!keyboardPreviewKey && activeGroupId === entry.group.id}
                    onOpen={onOpenBot}
                    onManageMembers={() => onEditGroup(entry.group)}
                    onDelete={() => onDeleteGroup(entry.group)}
                    dragHandle={canReorder}
                    {...renameProps(entry.id)}
                    selection={selectionForEntry(entry)}
                  />
                </BotSidebarDragFrame>
              )
            }
            return wrap(renderBotRow(entry, dragIndex, fallback, previewRef))
          }}
        />
      ) : null}
    </>
  )
}
