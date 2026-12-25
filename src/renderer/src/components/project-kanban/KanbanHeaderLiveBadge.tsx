import React, { useEffect } from 'react'
import { KanbanSquare } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { reconcileProjectKanbanDisabledState } from '@/store/slices/ui/project-kanban-disabled-reconciliation'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { readBots, useBotsEnabled } from '@/lib/bot-catalog'
import { openBotSession } from '@/components/bots/bot-session-open'
import { isProjectKanbanEnabled } from '../../../../shared/settings/project-kanban-setting'
import { useProjectKanbanLiveCounts } from './project-kanban-live-counts'

const NO_DRAG_BUTTON_STYLE: React.CSSProperties & Record<'WebkitAppRegion', string> = {
  WebkitAppRegion: 'no-drag'
}

/** Installs the popout -> main Open Chat IPC bridge and exits Kanban immediately if disabled. */
export function useProjectKanbanGlobalShortcut(): void {
  const projectKanbanEnabled = useAppStoreKey('settings', (settings) =>
    isProjectKanbanEnabled(settings)
  )

  useEffect(() => {
    const reconcileIfDisabled = (): void => {
      const state = useAppStore.getState()
      const patch = reconcileProjectKanbanDisabledState(state, state.settings)
      if (Object.keys(patch).length > 0) {
        useAppStore.setState(patch)
      }
    }
    reconcileIfDisabled()
    return subscribeAppStoreKeys(['settings', 'activeView'], reconcileIfDisabled)
  }, [])

  useEffect(() => {
    if (!projectKanbanEnabled || !isMainWindow() || typeof window === 'undefined') {
      return
    }
    const offReveal = window.api?.projectKanban?.onRevealBotChat?.(({ botId, sessionId }) => {
      if (!isProjectKanbanEnabled(useAppStore.getState().settings)) {
        return
      }
      const bot = readBots().find((entry) => entry.id === botId)
      if (!bot) {
        return
      }
      const targetSession = sessionId ?? bot.chatSessionId
      if (targetSession) {
        if (useAppStore.getState().activeView === 'kanban') {
          appStoreActions.closeKanbanPage()
        }
        openBotSession(bot, targetSession)
      }
    })
    return () => offReveal?.()
  }, [projectKanbanEnabled])
}

/** Compact live pill in the top bar jumping directly to the Project Kanban board. */
export function KanbanHeaderLiveBadge(): React.JSX.Element | null {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const projectKanbanEnabled = useAppStoreKey('settings', (settings) =>
    isProjectKanbanEnabled(settings)
  )
  const activeView = useAppStoreKey('activeView')
  const mainWin = isMainWindow()

  const summary = useProjectKanbanLiveCounts(mainWin && botsEnabled && projectKanbanEnabled)
  if (!mainWin || !botsEnabled || !projectKanbanEnabled) {
    return null
  }

  const hasActivity = summary.needsYouCount > 0 || summary.inProgressCount > 0
  const isActive = activeView === 'kanban'
  if (!hasActivity && !isActive) {
    return null
  }

  const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  const shortcutHint = isMac ? '⌥⇧B' : 'Alt+Shift+B'
  const label = t(
    'projectKanban.headerBadge.label',
    'Needs You {{needsYou}} · Running {{running}}',
    {
      needsYou: summary.needsYouCount,
      running: summary.inProgressCount
    }
  )

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-kanban-header-badge=""
          aria-pressed={isActive}
          aria-label={t('projectKanban.headerBadge.aria', 'Project Board: {{label}}', { label })}
          style={NO_DRAG_BUTTON_STYLE}
          onClick={() => appStoreActions.toggleKanbanPage()}
          className={cn(
            'mr-1.5 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-3xs font-medium tabular-nums transition-colors',
            isActive
              ? 'border-foreground/30 bg-accent text-foreground'
              : summary.needsYouCount > 0
                ? 'border-primary/40 bg-[color-mix(in_srgb,var(--primary)_8%,var(--background))] text-foreground hover:bg-[color-mix(in_srgb,var(--primary)_14%,var(--background))]'
                : 'border-border bg-background/80 text-muted-foreground hover:bg-accent hover:text-foreground'
          )}
        >
          <KanbanSquare className="size-3 shrink-0" aria-hidden />
          {summary.needsYouCount > 0 ? (
            <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
          ) : null}
          <span className="whitespace-nowrap">{label}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        <span>
          {t('projectKanban.headerBadge.tooltip', 'Toggle Project Board ({{shortcut}})', {
            shortcut: shortcutHint
          })}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
