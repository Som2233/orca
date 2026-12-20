import { useMemo } from 'react'
import { usePublishedPendingBots } from './bot-needs-you-published'
import { useShallow } from '@/store/shallow'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotFolders } from './bot-folder-storage'
import { arrangeFolders } from './bot-sidebar-folders'
import {
  isBotPinned,
  partitionPinnedBotEntries,
  withBotSidebarPinDivider
} from '../../../../shared/bots/bot-sidebar-pin'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import {
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { partitionPrimaryBotEntry, primaryBotEntryKey } from '../../../../shared/bots/bot-primary'

const emptyIds: ReadonlySet<string> = new Set()

/** True when a folder hides non-top saved members via filters rather than primary/pin promotion. */
export function isFolderMembersFiltered(
  folderKeys: readonly string[],
  savedIds: ReadonlySet<string>,
  excludedTopIds: string | null | ReadonlySet<string>
): boolean {
  if (typeof excludedTopIds === 'string') {
    return folderKeys.some((key) => key !== excludedTopIds && savedIds.has(key))
  }
  if (excludedTopIds && excludedTopIds.size > 0) {
    return folderKeys.some((key) => !excludedTopIds.has(key) && savedIds.has(key))
  }
  return folderKeys.some((key) => savedIds.has(key))
}

export function useBotSidebarList(
  savedEntries: BotSidebarSelectionEntry[],
  botWorkspaceId: string | null,
  activeWorkspaceId: string | null,
  tabScoped: boolean,
  foldersEnabled: boolean
) {
  // Compute home & worker statuses once and share across sorting and folded preview.
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = poppedOutBotEntryKeys(savedEntries, ownershipIndex)
  const savedHomeBots = savedEntries.map((entry) => ({
    home: entry.home,
    bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
  }))
  const homeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = new Map(
    savedEntries.map(({ home }, i) => [getFolderWorkspaceHostIdentity(home), homeWorkers[i]!])
  )
  const savedRows = savedEntries.filter((e) => e.kind === 'bot')
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = new Map<string, BotPreviewSignal>()
  const factById = new Map<string, (typeof savedFacts)[number]>()
  const layout = useBotFolders(foldersEnabled)
  const sortBy = useAppStoreKey('botSidebarView', (s) => s.sortBy)
  const configuredPrimaryBotId = useAppStoreKey('primaryBotId')
  const rawPrimaryEntryKey = primaryBotEntryKey(configuredPrimaryBotId)
  // Ignore dirty persisted IDs that resolve to a BotGroup or an external shared bot.
  const primaryEntryKey = useMemo(() => {
    if (!rawPrimaryEntryKey) {
      return null
    }
    const match = savedEntries.find((entry) => entry.id === rawPrimaryEntryKey)
    if (!match || match.kind !== 'bot' || sharedBotHostOf(match.bot.hostId) !== null) {
      return null
    }
    return rawPrimaryEntryKey
  }, [rawPrimaryEntryKey, savedEntries])
  const manual = sortBy === 'manual'
  const hideSleeping = useAppStoreKey('botSidebarView', (s) => s.hideSleepingBots) && !tabScoped
  const pending = usePublishedPendingBots(hideSleeping)
  const hasFolded = useMemo(() => layout.folders.some((f) => f.folded), [layout.folders])
  const permissions = hasFolded ? new Set<string>() : null
  const asleepIds = new Set<string>()
  for (const fact of savedFacts) {
    const key = botSidebarEntryKey(fact.bot)
    if (sortBy === 'smart') {
      sortSignals.set(key, fact.sortSignal)
    }
    factById.set(key, fact)
    if (permissions && fact.status === 'permission') {
      permissions.add(botRefKey(fact.bot))
    }
    if (!hideSleeping || key === primaryEntryKey) {
      continue
    }
    // Keep the open bot and any popped-out bot visible.
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const sleeping =
      fact.sortSignal !== 'attention' &&
      botPreviewSignal(fact) === null &&
      !poppedOutEntryKeys.has(key) &&
      (fact.bot.paused || !pending?.has(botRefKey(fact.bot)))
    const workers = homeWorkersByHostIdentity.get(home)?.workers
    const away = botWorkspaceId !== folderWorkspaceKey(fact.home.id)
    if (sleeping && away && !workers?.some((w) => w.id === activeWorkspaceId)) {
      asleepIds.add(key)
    }
  }
  const arranged = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  const pinnedBotIds = useAppStoreKey('pinnedBotIds')
  const { primary, rest } = useMemo(
    () => partitionPrimaryBotEntry(arranged, primaryEntryKey ? configuredPrimaryBotId : null),
    [arranged, configuredPrimaryBotId, primaryEntryKey]
  )
  const { pinned, unpinned } = useMemo(
    () => partitionPinnedBotEntries(rest, pinnedBotIds ?? []),
    [rest, pinnedBotIds]
  )
  const pinnedIdSet = useMemo(
    () => (pinned.length > 0 ? new Set(pinned.map((entry) => entry.id)) : emptyIds),
    [pinned]
  )
  const topEntries = useMemo(() => (primary ? [primary, ...pinned] : pinned), [primary, pinned])
  const topIdSet = useMemo(
    () => (topEntries.length > 0 ? new Set(topEntries.map((entry) => entry.id)) : emptyIds),
    [topEntries]
  )
  const hasPinnedTop =
    pinned.length > 0 || (primary !== null && isBotPinned(pinnedBotIds ?? [], primary.id))
  const grouped = useMemo(
    () =>
      layout.folders.length || (manual && layout.loose.length)
        ? arrangeFolders(topEntries.length > 0 ? unpinned : arranged, layout, manual)
        : null,
    [arranged, layout, manual, topEntries.length, unpinned]
  )
  const all = useMemo(
    () =>
      topEntries.length > 0
        ? [...topEntries, ...(grouped?.all ?? unpinned)]
        : (grouped?.all ?? arranged),
    [arranged, grouped, topEntries, unpinned]
  )
  const entries = useMemo(
    () =>
      topEntries.length > 0
        ? [...topEntries, ...(grouped?.visible ?? unpinned)]
        : (grouped?.visible ?? arranged),
    [arranged, grouped, topEntries, unpinned]
  )
  const rows = useMemo(() => {
    if (topEntries.length === 0) {
      return grouped?.rows ?? entries
    }
    const tailRows = grouped?.rows ?? unpinned
    return hasPinnedTop
      ? withBotSidebarPinDivider(topEntries, tailRows)
      : [...topEntries, ...tailRows]
  }, [entries, grouped, hasPinnedTop, topEntries, unpinned])
  const facts = all.flatMap((entry) => factById.get(entry.id) ?? [])
  const savedIds = useMemo(
    () => (layout.folders.length ? new Set(savedEntries.map((e) => e.id)) : emptyIds),
    [savedEntries, layout.folders]
  )
  return {
    homeWorkers,
    arranged: all,
    layout,
    entries,
    rows,
    grouped,
    manual,
    facts,
    permissions: useShallow((keys: ReadonlySet<string>) => keys)(permissions ?? emptyIds),
    savedIds,
    pinnedIdSet,
    topIdSet,
    primaryEntryKey,
    isFolderFiltered: (folderKeys: readonly string[]) =>
      isFolderMembersFiltered(folderKeys, savedIds, topIdSet)
  }
}
