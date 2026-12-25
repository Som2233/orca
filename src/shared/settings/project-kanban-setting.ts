import type { GlobalSettings } from './global-settings-types'

/** Unified experimental gate for Project Kanban and the shared Pipeline Library; defaults off. */
export function isProjectKanbanEnabled(
  settings: Partial<Pick<GlobalSettings, 'experimentalProjectKanban'>> | null | undefined
): boolean {
  return settings?.experimentalProjectKanban === true
}
