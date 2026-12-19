import React from 'react'
import { Pin, PinOff } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isBotPinned } from '../../../../shared/bots/bot-sidebar-pin'

export function useIsBotSidebarPinned(entryKey: string): boolean {
  return useAppStoreKey('pinnedBotIds', (ids) => isBotPinned(ids ?? [], entryKey))
}

/** Subtle hover pin toggle & restrained pinned indicator beside a row's timestamp/badge slot. */
export function BotSidebarPinSlot({
  entryKey,
  trailing
}: {
  entryKey: string
  trailing: React.ReactNode
}): React.JSX.Element {
  const isPinned = useIsBotSidebarPinned(entryKey)
  const hasTrailing = Boolean(trailing)
  const occupiesSpace = isPinned || hasTrailing
  return (
    <span
      className={cn(
        'flex shrink-0 items-center',
        occupiesSpace ? 'ml-auto' : '-ml-1.5 group-hover/bot-row:ml-auto focus-within:ml-auto'
      )}
    >
      <BotSidebarPinButton entryKey={entryKey} isPinned={isPinned} hasSibling={hasTrailing} />
      {trailing}
    </span>
  )
}

function BotSidebarPinButton({
  entryKey,
  isPinned,
  hasSibling
}: {
  entryKey: string
  isPinned: boolean
  hasSibling: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = isPinned ? t('bots.row.unpin', 'Unpin') : t('bots.row.pin', 'Pin to top')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-bot-pin-button=""
          data-bot-pinned={isPinned ? 'true' : undefined}
          aria-label={label}
          aria-pressed={isPinned}
          className={cn(
            'group/pin inline-flex h-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors outline-none',
            'hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
            isPinned
              ? cn('w-5 text-muted-foreground/80', hasSibling && 'mr-0.5')
              : cn(
                  'pointer-events-none w-0 overflow-hidden opacity-0',
                  'group-hover/bot-row:pointer-events-auto group-hover/bot-row:w-5 group-hover/bot-row:opacity-100',
                  'focus-visible:pointer-events-auto focus-visible:w-5 focus-visible:opacity-100',
                  hasSibling && 'group-hover/bot-row:mr-0.5 focus-visible:mr-0.5'
                )
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            appStoreActions.togglePinnedBotId(entryKey)
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {isPinned ? (
            <>
              <Pin className="size-3 group-hover/pin:hidden" aria-hidden />
              <PinOff className="hidden size-3 group-hover/pin:block" aria-hidden />
            </>
          ) : (
            <Pin className="size-3" aria-hidden />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Mounted inside ContextMenuContent so closed rows hold zero menu subscriptions. */
export function BotSidebarPinMenuItem({ entryKey }: { entryKey: string }): React.JSX.Element {
  const t = useTranslate()
  const isPinned = useIsBotSidebarPinned(entryKey)
  return (
    <ContextMenuItem onSelect={() => appStoreActions.togglePinnedBotId(entryKey)}>
      {isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
      {isPinned ? t('bots.row.unpin', 'Unpin') : t('bots.row.pin', 'Pin to top')}
    </ContextMenuItem>
  )
}

export function BotSidebarPinDivider(): React.JSX.Element {
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      data-bot-pin-divider=""
      className="mx-2 my-1 border-t border-worktree-sidebar-divider"
    />
  )
}
