import { Briefcase } from 'lucide-react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { HideSidebarMenu, SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from './sidebar-nav-controls'

export function SidebarProgramsNavButton(): React.JSX.Element | null {
  const t = useTranslate()
  const showPrograms = useAppStoreKey(
    'settings',
    (settings) => settings?.showProgramsButton !== false
  )
  const active = useAppStoreKey('activeView', (activeView) => activeView === 'programs')

  if (!showPrograms) {
    return null
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          data-workspace-board-dismiss=""
          data-sidebar-programs-nav=""
          onClick={() => appStoreActions.openProgramsPage()}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
            active
              ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
              : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
          )}
        >
          <Briefcase
            className={cn('size-4 shrink-0', !active && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME)}
            strokeWidth={active ? 2.25 : 1.75}
            aria-hidden
          />
          <span className="flex-1 truncate">{t('programs.nav.title', 'Long-term projects')}</span>
        </button>
      </ContextMenuTrigger>
      <HideSidebarMenu
        onHide={() => {
          void appStoreActions.updateSettings({ showProgramsButton: false })
        }}
      />
    </ContextMenu>
  )
}
