import './assets/renderer.css'
import { StrictMode, useEffect } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { applyStartupAppTheme, useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { applyCodeFontSmoothing } from './lib/editor/appearance/code-font-smoothing'
import { I18nProvider } from './i18n/I18nProvider'
import { useTranslate } from './i18n/use-translate'
import { useAppStore } from './store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { LOCAL_RUNTIME_CLIENT_TARGET } from '../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { isProjectKanbanEnabled } from '../../shared/settings/project-kanban-setting'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { emitBotsChangedWindowEvent } from './lib/bots-changed-window-event'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'
import { ProjectKanbanPage } from './components/project-kanban/ProjectKanbanPage'
import { PipelineLibraryTrigger } from './components/pipeline-library/PipelineLibraryTrigger'

const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)

function applyPopoutFonts(settings: GlobalSettings | null): void {
  document.documentElement.style.setProperty(
    '--app-font-family',
    buildAppFontFamily(settings?.appFontFamily)
  )
  applyCodeFontSmoothing(settings?.codeFontSmoothing)
}

let startupSettings: GlobalSettings | null = null
try {
  startupSettings = window.api.settings.getSync()
} catch {
  // Async hydration below remains available.
}
if (startupSettings) {
  useAppStore.setState({ settings: startupSettings })
}
applyStartupAppTheme(startupSettings)
applyPopoutFonts(startupSettings)

function KanbanPopoutSettingsSync(): null {
  const settings = useAppStoreKey('settings')
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppThemePaint()

  useEffect(() => {
    let disposed = false
    const setSettings = (next: GlobalSettings): void => {
      if (!disposed) {
        useAppStore.setState({ settings: next })
      }
    }
    const offChanged = window.api.settings.onChanged((updates) => {
      const current = useAppStore.getState().settings
      if (current) {
        setSettings({ ...current, ...updates })
      }
    })
    void window.api.settings
      .get()
      .then(setSettings)
      .catch(() => undefined)
    return () => {
      disposed = true
      offChanged()
    }
  }, [])

  useEffect(() => {
    applyPopoutFonts(settings)
  }, [settings])

  useEffect(() => {
    const offBotChanges = window.api.botChanges.onChanged((scope) =>
      emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, scope)
    )
    return () => {
      offBotChanges()
    }
  }, [])

  return null
}

function KanbanPopoutRoot(): React.JSX.Element | null {
  const t = useTranslate()
  const projectKanbanEnabled = useAppStoreKey('settings', (settings) =>
    isProjectKanbanEnabled(settings)
  )
  useEffect(() => {
    document.title = t('native.dialog.projectKanbanTitle', 'Orca Project Board')
  }, [t])
  if (!projectKanbanEnabled) {
    return null
  }
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="project-kanban-popout.root"
      surface="app-root"
      title={t('projectKanban.popoutError.title', 'Project Board hit an error.')}
      description={t(
        'projectKanban.popoutError.description',
        'Retry to reload the Project Board window, or reopen it from Orca.'
      )}
    >
      <TooltipProvider>
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
          <ProjectKanbanPage
            isPopout
            pipelinesSlot={
              <PipelineLibraryTrigger runtimeTarget={LOCAL_RUNTIME_CLIENT_TARGET} size="toolbar" />
            }
          />
        </div>
        <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
      </TooltipProvider>
    </RecoverableRenderErrorBoundary>
  )
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Project Kanban pop-out root element not found.')
}

getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <KanbanPopoutSettingsSync />
      <KanbanPopoutRoot />
    </I18nProvider>
  </StrictMode>
)
