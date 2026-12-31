// Resolves the effective workspace target for FileExplorer (supporting right-sidebar sub-bot inspection).
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  useActiveWorktree,
  useWorktreeById
} from '@/store/workspaces/selection/use-selected-worktree'
import {
  useInspectedRightSidebarBotRef,
  useIsPrimaryConsoleActive,
  useRightSidebarBot
} from '@/components/bots/right-sidebar-inspected-bot'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { useFileListOperationOwner } from './file-explorer-operation-owner'

export function useEffectiveExplorerWorktree() {
  const storeActiveWorktreeId = useAppStoreKey('activeWorktreeId')
  const inspectedRef = useInspectedRightSidebarBotRef()
  const isPrimaryConsoleActive = useIsPrimaryConsoleActive()
  const inspectedBot = useRightSidebarBot(storeActiveWorktreeId)
  const canOverride = Boolean(inspectedRef && isPrimaryConsoleActive && inspectedBot)
  const overrideWorktreeId =
    canOverride && inspectedBot ? folderWorkspaceKey(inspectedBot.folderWorkspaceId) : null
  const overrideHostId = canOverride && inspectedBot ? inspectedBot.hostId : undefined
  const activeWorktreeId = overrideWorktreeId ?? storeActiveWorktreeId
  const storeActiveWorktree = useActiveWorktree()
  const overrideWorktree = useWorktreeById(overrideWorktreeId, overrideHostId)
  const activeWorktree = overrideWorktreeId ? overrideWorktree : storeActiveWorktree
  return { activeWorktreeId, activeWorktree }
}

export function useFileExplorerOwnerKey(): string {
  const { activeWorktreeId } = useEffectiveExplorerWorktree()
  const owner = useFileListOperationOwner(activeWorktreeId)
  return JSON.stringify(owner)
}
