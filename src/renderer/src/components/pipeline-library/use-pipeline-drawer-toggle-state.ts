import { useCallback, useEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { isProjectKanbanEnabled } from '../../../../shared/settings/project-kanban-setting'

/** Tracks Pipeline Library drawer open state and closes it immediately if the toggle turns off. */
export function usePipelineDrawerToggleState(): {
  enabled: boolean
  open: boolean
  setOpen: (next: boolean | ((current: boolean) => boolean)) => void
  openDrawer: (() => void) | undefined
} {
  const enabled = useAppStoreKey('settings', (settings) => isProjectKanbanEnabled(settings))
  const [open, setOpen] = useState(false)
  const openDrawer = useCallback(() => setOpen(true), [])

  useEffect(() => {
    let wasEnabled = isProjectKanbanEnabled(useAppStore.getState().settings)
    return subscribeAppStoreKeys(['settings'], () => {
      const next = isProjectKanbanEnabled(useAppStore.getState().settings)
      if (wasEnabled && !next) {
        setOpen(false)
      }
      wasEnabled = next
    })
  }, [])

  return { enabled, open: enabled && open, setOpen, openDrawer: enabled ? openDrawer : undefined }
}
