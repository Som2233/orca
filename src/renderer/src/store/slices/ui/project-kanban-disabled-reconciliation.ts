import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isProjectKanbanEnabled } from '../../../../../shared/settings/project-kanban-setting'
import type { AppState } from '../../types'
import { rewindHistoryIndexPastView } from './workspace-navigation-history'

/** Exits Kanban and clears saved return-view pointers when the experiment is disabled. */
export function reconcileProjectKanbanDisabledState(
  state: AppState,
  nextSettings: GlobalSettings | null | undefined
): Partial<AppState> {
  if (isProjectKanbanEnabled(nextSettings)) {
    return {}
  }
  const patch: Partial<AppState> = {}
  if (state.activeView === 'kanban') {
    patch.activeView = state.previousViewBeforeKanban
    patch.worktreeNavHistoryIndex = rewindHistoryIndexPastView(state, 'kanban')
  }
  if (state.previousViewBeforeSettings === 'kanban') {
    patch.previousViewBeforeSettings = 'terminal'
  }
  if (state.previousViewBeforeTasks === 'kanban') {
    patch.previousViewBeforeTasks = 'terminal'
  }
  if (state.previousViewBeforeActivity === 'kanban') {
    patch.previousViewBeforeActivity = 'terminal'
  }
  if (state.previousViewBeforeAutomations === 'kanban') {
    patch.previousViewBeforeAutomations = 'terminal'
  }
  if (state.previousViewBeforeSpace === 'kanban') {
    patch.previousViewBeforeSpace = 'terminal'
  }
  if (state.previousViewBeforeSkills === 'kanban') {
    patch.previousViewBeforeSkills = 'terminal'
  }
  if (state.previousViewBeforeMobile === 'kanban') {
    patch.previousViewBeforeMobile = 'terminal'
  }
  if (state.previousViewBeforePlugins === 'kanban') {
    patch.previousViewBeforePlugins = 'terminal'
  }
  if (state.previousViewBeforeArtifacts === 'kanban') {
    patch.previousViewBeforeArtifacts = 'terminal'
  }
  if (state.appRailPreview?.activeView === 'kanban') {
    patch.appRailPreview = { ...state.appRailPreview, activeView: 'terminal' }
  }
  return patch
}
