export const BOT_SIDEBAR_PIN_DIVIDER_ID = '__bot_sidebar_pin_divider__'

export const BOT_SIDEBAR_PINNED_DRAG_PARENT_ID = '__bot_sidebar_pinned__'

export const BOT_SIDEBAR_PINNED_DRAG_BUCKET = `parent:${BOT_SIDEBAR_PINNED_DRAG_PARENT_ID}`

type BotSidebarPinDividerRow = {
  kind: 'pin-divider'
  id: typeof BOT_SIDEBAR_PIN_DIVIDER_ID
}

type BotSidebarPinPartition<E> = {
  pinned: E[]
  unpinned: E[]
}

type BotSidebarDragDomains = {
  pinnedIds: string[]
  unpinnedIds: string[]
  pinnedSet: ReadonlySet<string>
}

/** Normalizes persisted or untrusted pinned bot IDs to a deduplicated ordered array of non-empty IDs. */
export function normalizePinnedBotIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      continue
    }
    const id = item.trim()
    if (!id || seen.has(id)) {
      continue
    }
    seen.add(id)
    normalized.push(id)
  }
  return normalized
}

/** Serializes pinned IDs into their canonical persisted array form. */
export function serializePinnedBotIds(ids: readonly string[]): string[] {
  return normalizePinnedBotIds(ids)
}

export function arePinnedBotIdsEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

export function isBotPinned(pinnedIds: readonly string[], id: string): boolean {
  const normalized = id.trim()
  return normalized.length > 0 && pinnedIds.includes(normalized)
}

/** Pins an entry ID by appending it to the end so earlier pinned entries keep their top slots. */
export function pinBotId(pinnedIds: readonly string[], id: string): string[] {
  const normalized = normalizePinnedBotIds(pinnedIds)
  const target = id.trim()
  if (!target || normalized.includes(target)) {
    return normalized
  }
  return [...normalized, target]
}

/** Unpins an entry ID while preserving the relative order of remaining pinned entries. */
export function unpinBotId(pinnedIds: readonly string[], id: string): string[] {
  const normalized = normalizePinnedBotIds(pinnedIds)
  const target = id.trim()
  if (!target || !normalized.includes(target)) {
    return normalized
  }
  return normalized.filter((candidate) => candidate !== target)
}

/** Unpins one or more entry IDs while preserving the relative order of remaining pinned entries. */
export function unpinBotIds(pinnedIds: readonly string[], ids: readonly string[]): string[] {
  const normalized = normalizePinnedBotIds(pinnedIds)
  const targets = new Set(normalizePinnedBotIds(ids))
  if (targets.size === 0 || !normalized.some((id) => targets.has(id))) {
    return normalized
  }
  return normalized.filter((candidate) => !targets.has(candidate))
}

export function togglePinnedBotId(pinnedIds: readonly string[], id: string): string[] {
  const normalized = normalizePinnedBotIds(pinnedIds)
  const target = id.trim()
  if (!target) {
    return normalized
  }
  return normalized.includes(target) ? unpinBotId(normalized, target) : pinBotId(normalized, target)
}

/**
 * Partitions sidebar entries into pinned (ordered by `pinnedIds`) and unpinned (preserving input
 * sort order). Stale or unavailable pinned IDs are silently skipped with zero duplicate entries.
 */
export function partitionPinnedBotEntries<E extends { id: string }>(
  entries: readonly E[],
  pinnedIds: readonly string[]
): BotSidebarPinPartition<E> {
  if (pinnedIds.length === 0 || entries.length === 0) {
    return { pinned: [], unpinned: [...entries] }
  }
  const byId = new Map<string, E>()
  for (const entry of entries) {
    byId.set(entry.id, entry)
  }
  const pinned: E[] = []
  const pinnedSet = new Set<string>()
  for (const rawId of pinnedIds) {
    const id = rawId.trim()
    if (!id || pinnedSet.has(id)) {
      continue
    }
    const entry = byId.get(id)
    if (entry) {
      pinnedSet.add(id)
      pinned.push(entry)
    }
  }
  if (pinned.length === 0) {
    return { pinned: [], unpinned: [...entries] }
  }
  const unpinned: E[] = []
  for (const entry of entries) {
    if (!pinnedSet.has(entry.id)) {
      unpinned.push(entry)
    }
  }
  return { pinned, unpinned }
}

/** Returns entries with pinned items fixed at the top; zero-state passthrough when none are pinned. */
export function orderBotSidebarEntriesWithPins<E extends { id: string }>(
  entries: readonly E[],
  pinnedIds: readonly string[]
): E[] {
  if (pinnedIds.length === 0 || entries.length === 0) {
    return [...entries]
  }
  const { pinned, unpinned } = partitionPinnedBotEntries(entries, pinnedIds)
  if (pinned.length === 0) {
    return [...entries]
  }
  return [...pinned, ...unpinned]
}

/** Inserts a divider row between pinned and unpinned rows only when both sections are non-empty. */
export function withBotSidebarPinDivider<T>(
  pinned: readonly T[],
  unpinnedRows: readonly T[]
): (T | BotSidebarPinDividerRow)[] {
  if (pinned.length === 0) {
    return [...unpinnedRows]
  }
  if (unpinnedRows.length === 0) {
    return [...pinned]
  }
  return [...pinned, { kind: 'pin-divider', id: BOT_SIDEBAR_PIN_DIVIDER_ID }, ...unpinnedRows]
}

/** Splits visible sidebar entries into disjoint pinned and unpinned drag domains. */
export function getBotSidebarDragDomains<E extends { id: string }>(
  entries: readonly E[],
  pinnedIds: readonly string[]
): BotSidebarDragDomains {
  const { pinned, unpinned } = partitionPinnedBotEntries(entries, pinnedIds)
  const visiblePinnedIds = pinned.map((entry) => entry.id)
  return {
    pinnedIds: visiblePinnedIds,
    unpinnedIds: unpinned.map((entry) => entry.id),
    pinnedSet: new Set(visiblePinnedIds)
  }
}

export function isCrossGroupBotDrag(
  sourceId: string,
  targetId: string,
  pinnedSet: ReadonlySet<string>
): boolean {
  return pinnedSet.has(sourceId) !== pinnedSet.has(targetId)
}

/**
 * Reorders a pinned entry within the pinned domain using insertion-slot drop index semantics.
 * Cross-group drags (unpinned `draggedId`) return the normalized pinned list unchanged.
 * Hidden or offline pinned IDs stay in their existing slots when `visiblePinnedIds` is a subset.
 */
export function reorderPinnedBotIds(
  pinnedIds: readonly string[],
  draggedId: string,
  dropIndex: number,
  visiblePinnedIds?: readonly string[]
): string[] {
  const normalized = normalizePinnedBotIds(pinnedIds)
  const target = draggedId.trim()
  if (!target || !normalized.includes(target)) {
    return normalized
  }
  const visible = visiblePinnedIds
    ? normalizePinnedBotIds(visiblePinnedIds).filter((id) => normalized.includes(id))
    : normalized
  const sourceIndex = visible.indexOf(target)
  if (sourceIndex === -1 || visible.length <= 1) {
    return normalized
  }
  const siblings = visible.filter((id) => id !== target)
  const adjustedDrop = dropIndex > sourceIndex ? dropIndex - 1 : dropIndex
  const insertAt = Math.max(0, Math.min(siblings.length, adjustedDrop))
  const reorderedVisible = siblings.slice()
  reorderedVisible.splice(insertAt, 0, target)
  if (reorderedVisible.every((id, index) => id === visible[index])) {
    return normalized
  }
  return spliceVisiblePinnedOrder(normalized, visible, reorderedVisible)
}

/**
 * Applies bucket slot updates emitted by sidebar drag-commit to `pinnedIds`, preserving hidden
 * pinned IDs in their slots and ignoring any IDs outside the pinned group.
 */
export function applyPinnedOrderUpdates(
  pinnedIds: readonly string[],
  visiblePinnedIds: readonly string[],
  slotUpdates: ReadonlyMap<string, number>
): string[] {
  const normalized = normalizePinnedBotIds(pinnedIds)
  if (normalized.length <= 1 || slotUpdates.size === 0) {
    return normalized
  }
  const visible = normalizePinnedBotIds(visiblePinnedIds).filter((id) => normalized.includes(id))
  if (visible.length <= 1) {
    return normalized
  }
  const reorderedVisible = visible
    .map((id, index) => ({ id, index, slot: slotUpdates.get(id) ?? index }))
    .sort((left, right) => left.slot - right.slot || left.index - right.index)
    .map(({ id }) => id)
  if (reorderedVisible.every((id, index) => id === visible[index])) {
    return normalized
  }
  return spliceVisiblePinnedOrder(normalized, visible, reorderedVisible)
}

function spliceVisiblePinnedOrder(
  allPinned: readonly string[],
  visibleBefore: readonly string[],
  visibleAfter: readonly string[]
): string[] {
  const visibleSet = new Set(visibleBefore)
  let nextVisibleIndex = 0
  return allPinned.map((id) => (visibleSet.has(id) ? visibleAfter[nextVisibleIndex++]! : id))
}
