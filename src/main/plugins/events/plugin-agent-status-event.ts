import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import type { PluginAgentStatusChangedPayload } from '../../../shared/plugins/events/plugin-events'
import type { WorktreeMetaIdentitySource } from '../../persistence/worktree-meta-host-identity'
import { pluginAgentWorkspaceListId } from './plugin-event-workspace-id'
import { pluginAgentSessionId } from '../workers/host-api/plugin-workspace-projection'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'

type HarnessAgentStatusObserver = (payload: PluginAgentStatusChangedPayload) => void
const harnessStatusObservers = new Set<HarnessAgentStatusObserver>()

/** Registers a host-side observer (e.g. CrossBotAskWatchdog) for agent status change events. */
export function registerHarnessAgentStatusObserver(
  observer: HarnessAgentStatusObserver
): () => void {
  harnessStatusObservers.add(observer)
  return () => harnessStatusObservers.delete(observer)
}

/** Exclude restored rows from live automation triggers; optional mainAgent preserves old-host compatibility.
 *  `store` names each worktree by the id `workspace.list` gives it. */
export function projectPluginAgentStatusChangedPayload(
  enriched: Pick<
    EnrichedAgentHookEventPayload,
    | 'worktreeId'
    | 'connectionId'
    | 'paneKey'
    | 'receivedAt'
    | 'restoredUnconfirmed'
    | 'payload'
    | 'providerSession'
  >,
  store: WorktreeMetaIdentitySource | null | undefined
): PluginAgentStatusChangedPayload | null {
  if (enriched.restoredUnconfirmed) {
    return null
  }
  // A teammate's agent on this host reaches plugins as a paired computer's does: in its Home.
  const worktreeId = enriched.worktreeId ? toWireWorkspaceId(enriched.worktreeId) : undefined
  const mainAgent = enriched.payload.mainAgent
  const sessionId = pluginAgentSessionId(enriched.providerSession)
  const listId = worktreeId
    ? pluginAgentWorkspaceListId(store, worktreeId, enriched.connectionId)
    : undefined
  const projected: PluginAgentStatusChangedPayload = {
    workspaceId: worktreeId ?? null,
    ...(listId ? { workspaceListId: listId } : {}),
    paneKey: enriched.paneKey,
    state: enriched.payload.state,
    receivedAt: enriched.receivedAt,
    ...(mainAgent
      ? {
          mainAgent: {
            state: mainAgent.state,
            ...(mainAgent.outcome ? { outcome: mainAgent.outcome } : {}),
            stateStartedAt: mainAgent.stateStartedAt
          }
        }
      : {}),
    ...(sessionId ? { sessionId } : {})
  }
  for (const observer of harnessStatusObservers) {
    try {
      observer(projected)
    } catch {
      // Never block plugin event projection on observer failures.
    }
  }
  return projected
}
