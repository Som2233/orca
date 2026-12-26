import { useCallback, useMemo, useOptimistic } from 'react'
import { usePublishedPendingBots } from './bot-needs-you-published'
import { useShallow } from '@/store/shallow'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotFolders } from './bot-folder-storage'
import {
  canHidePoppedOut,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { folderLayoutHere, withoutFoldersElsewhere } from './bot-folder-partial-view'
import type { BotAskPanes } from './bot-folder-attention'
import { arrangeFolders } from './bot-sidebar-folders'
import { askSet } from '@/lib/bot-catalog-attention'
import { arrangePins, canPin, useBotPins } from './bot-pins'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import {
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  useBotHomeWorkers,
  useBotSidebarArrangement,
  type BotHomeWorkerInput
} from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { partitionPrimaryBotEntry, primaryBotEntryKey } from '#shared/bots/bot-primary'

const emptyIds: ReadonlySet<string> = new Set()

/** True when a folder hides non-primary saved members via filters rather than primary-bot promotion. */
export function isFolderMembersFiltered(
  folderKeys: readonly string[],
  savedIds: ReadonlySet<string>,
  primaryEntryKey: string | null
): boolean {
  return folderKeys.some((key) => key !== primaryEntryKey && savedIds.has(key))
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
  const poppedOutEntryKeys = useMemo(
    () => poppedOutBotEntryKeys(savedEntries, ownershipIndex),
    [savedEntries, ownershipIndex]
  )
  const savedHomeBots = useMemo<BotHomeWorkerInput[]>(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' ? entry.bot : null
      })),
    [savedEntries]
  )
  const homeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = new Map(
    savedEntries.map(({ home }, i) => [getFolderWorkspaceHostIdentity(home), homeWorkers[i]!])
  )
  const savedRows = savedEntries.filter((e) => e.kind === 'bot')
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = new Map<string, BotPreviewSignal>()
  const factById = new Map<string, (typeof savedFacts)[number]>()
  const sharedLayout = useBotFolders(foldersEnabled)
  const ownFolds = useAppStoreKey('collapsedGroups', (s) => (isSecondaryAppWindow() ? s : null))
  const layout = useMemo(
    () => (ownFolds ? folderLayoutHere(sharedLayout, savedEntries, ownFolds) : sharedLayout),
    [ownFolds, sharedLayout, savedEntries]
  )
  const hidesPoppedOut =
    useAppStoreKey('botSidebarView', (s) => s.hidePoppedOutBots) && canHidePoppedOut()
  const shownLayout = useMemo(
    () =>
      hidesPoppedOut ? withoutFoldersElsewhere(layout, savedEntries, poppedOutEntryKeys) : layout,
    [hidesPoppedOut, layout, savedEntries, poppedOutEntryKeys]
  )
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
  const pins = useBotPins(foldersEnabled)
  const pinKeys = askSet(pins.keys)
  const keepVisibleKeys = useMemo(() => {
    if (!primaryEntryKey || pinKeys.has(primaryEntryKey)) {
      return pinKeys
    }
    return new Set([...pinKeys, primaryEntryKey])
  }, [pinKeys, primaryEntryKey])
  const permissions = new Map<string, readonly (string | null)[]>()
  const asleepIds = new Set<string>()
  for (const fact of savedFacts) {
    const key = botSidebarEntryKey(fact.bot)
    if (sortBy === 'smart') {
      sortSignals.set(key, fact.sortSignal)
    }
    factById.set(key, fact)
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const asks = homeWorkersByHostIdentity.get(home)?.asks
    if (asks?.length) {
      permissions.set(botRefKey(fact.bot), asks)
    }
    if (!hideSleeping || key === primaryEntryKey) {
      continue
    }
    // Keep the open bot, any pinned one and any popped-out bot visible.
    const sleeping =
      fact.sortSignal !== 'attention' &&
      botPreviewSignal(fact) === null &&
      !poppedOutEntryKeys.has(key) &&
      !pinKeys.has(key) &&
      (fact.bot.paused || !pending?.has(botRefKey(fact.bot)))
    const workers = homeWorkersByHostIdentity.get(home)?.workers
    const away = botWorkspaceId !== folderWorkspaceKey(fact.home.id)
    if (sleeping && away && !workers?.some((w) => w.id === activeWorkspaceId)) {
      asleepIds.add(key)
    }
  }
  const sorted = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped, pinned: keepVisibleKeys }
  )
  const [preview, setPreview] = useOptimistic<{
    ids: readonly string[]
    sortBy: typeof sortBy
  } | null>(null)
  const showOrder = useCallback(
    (ids: readonly string[]) => setPreview({ ids, sortBy }),
    [setPreview, sortBy]
  )
  const arranged = useMemo(() => {
    if (!preview || preview.sortBy !== sortBy) {
      return sorted
    }
    const rank = new Map(preview.ids.map((id, index) => [id, index]))
    return sorted.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
  }, [preview, sorted, sortBy])
  const { primary, rest } = useMemo(
    () => partitionPrimaryBotEntry(arranged, primaryEntryKey ? configuredPrimaryBotId : null),
    [arranged, configuredPrimaryBotId, primaryEntryKey]
  )
  const grouped = useMemo(
    () =>
      layout.folders.length || layout.loose.length
        ? arrangeFolders(primary ? rest : arranged, shownLayout, manual)
        : null,
    [arranged, layout, shownLayout, manual, primary, rest]
  )
  const restAll = grouped?.all ?? rest
  const restRows = grouped?.rows ?? rest
  const pinned = useMemo(
    () => (pins.keys.length ? arrangePins(restRows, restAll, pins) : null),
    [pins, restRows, restAll]
  )
  const nonPrimaryRows = pinned?.rows ?? restRows
  const nonPrimaryEntries = pinned?.visible ?? grouped?.visible ?? rest
  const all = useMemo(() => (primary ? [primary, ...restAll] : restAll), [primary, restAll])
  const entries = useMemo(
    () => (primary ? [primary, ...nonPrimaryEntries] : nonPrimaryEntries),
    [primary, nonPrimaryEntries]
  )
  const rows = useMemo(
    () => (primary ? [primary, ...nonPrimaryRows] : nonPrimaryRows),
    [primary, nonPrimaryRows]
  )
  const facts = all.flatMap((entry) => factById.get(entry.id) ?? [])
  const savedIds = useMemo(
    () => (layout.folders.length ? new Set(savedEntries.map((e) => e.id)) : emptyIds),
    [savedEntries, layout.folders]
  )
  return {
    homeWorkers,
    arranged: all,
    showOrder,
    layout: shownLayout,
    sharedLayout,
    primary,
    primaryEntryKey,
    nonPrimaryRows,
    entries,
    rows,
    grouped,
    pinned,
    shown: rows.length > 0 || pinned !== null,
    topCount: pinned?.topCount ?? 0,
    /** The folder a row is drawn in; the primary bot and separate pins are drawn in none. */
    folderOf: (id: string) =>
      id === primaryEntryKey || pinned?.own.has(id) ? undefined : grouped?.byKey.get(id),
    canPin: foldersEnabled && canPin(),
    manual,
    facts,
    permissions: useShallow((asks: BotAskPanes) => asks)(permissions),
    savedIds,
    isFolderFiltered: (folderKeys: readonly string[]) =>
      isFolderMembersFiltered(folderKeys, savedIds, primaryEntryKey)
  }
}
