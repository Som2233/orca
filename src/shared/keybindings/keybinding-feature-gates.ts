import type { GlobalSettings } from '../settings/global-settings-types'
import { isProjectKanbanEnabled } from '../settings/project-kanban-setting'
import type { KeybindingActionId, KeybindingOverrides } from './types'
import { isWorkspaceBoardAvailable } from '../settings/workspace-board-availability'

const UNAVAILABLE_ACTIONS_CACHE = new Map<string, readonly KeybindingActionId[]>()
// Actions that ship with a non-empty default binding and must be masked even without user overrides.
const DEFAULT_BOUND_GATED_ACTIONS = new Set<KeybindingActionId>(['view.kanban'])

/** Actions whose feature is switched off: their saved chords stay stored but must not claim keys. */
export function getUnavailableKeybindingActionIds(
  settings:
    | Pick<
        GlobalSettings,
        'experimentalAgentDashboardPopout' | 'experimentalProjectKanban' | 'workspaceBoardAvailable'
      >
    | null
    | undefined
): readonly KeybindingActionId[] {
  const dashboardOff = settings?.experimentalAgentDashboardPopout !== true
  // A new profile has no Workspace board, so a chord synced or restored from elsewhere falls through.
  const boardOff = !isWorkspaceBoardAvailable(settings)
  const kanbanOff = !isProjectKanbanEnabled(settings)
  const cacheKey = `${dashboardOff ? 1 : 0}${boardOff ? 1 : 0}${kanbanOff ? 1 : 0}`
  const cached = UNAVAILABLE_ACTIONS_CACHE.get(cacheKey)
  if (cached) {
    return cached
  }
  const next: KeybindingActionId[] = []
  if (dashboardOff) {
    next.push('dashboard.toggle')
  }
  if (boardOff) {
    next.push('workspace.openBoard')
  }
  if (kanbanOff) {
    next.push('view.kanban')
  }
  UNAVAILABLE_ACTIONS_CACHE.set(cacheKey, next)
  return next
}

/** The overrides that may claim keys: unavailable actions' saved or default chords unbound, the same map when unchanged. */
export function maskUnavailableKeybindingOverrides(
  overrides: KeybindingOverrides,
  unavailableActionIds: readonly KeybindingActionId[]
): KeybindingOverrides {
  const masked = unavailableActionIds.filter((actionId) => {
    const existing = overrides[actionId]
    if (existing !== undefined) {
      return existing.length > 0
    }
    return DEFAULT_BOUND_GATED_ACTIONS.has(actionId)
  })
  if (masked.length === 0) {
    return overrides
  }
  const dispatchable = { ...overrides }
  for (const actionId of masked) {
    dispatchable[actionId] = []
  }
  return dispatchable
}
