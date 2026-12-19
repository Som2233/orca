import { describe, expect, it } from 'vitest'
import {
  applyPinnedOrderUpdates,
  arePinnedBotIdsEqual,
  BOT_SIDEBAR_PIN_DIVIDER_ID,
  getBotSidebarDragDomains,
  isBotPinned,
  isCrossGroupBotDrag,
  normalizePinnedBotIds,
  orderBotSidebarEntriesWithPins,
  partitionPinnedBotEntries,
  pinBotId,
  reorderPinnedBotIds,
  serializePinnedBotIds,
  togglePinnedBotId,
  unpinBotId,
  unpinBotIds,
  withBotSidebarPinDivider
} from './bot-sidebar-pin'
import {
  arrangeBotSidebarEntries,
  BOT_SIDEBAR_SORT_CHOICES,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarEntryActivity
} from './bot-sidebar-view'
import { UiUpdate } from '../rpc-contract/client-ui/client-ui-params'

type TestEntry =
  | {
      kind: 'bot'
      id: string
      bot: { id: string; name: string; paused: boolean; createdAt: number; sidebarOrder?: number }
    }
  | {
      kind: 'group'
      id: string
      group: { id: string; name: string; createdAt: number; sidebarOrder?: number }
    }

const makeBot = (
  uuid: string,
  name: string,
  options?: { hostId?: string; paused?: boolean; createdAt?: number; sidebarOrder?: number }
): TestEntry => ({
  kind: 'bot',
  id: `${options?.hostId ?? 'local'}/${uuid}`,
  bot: {
    id: uuid,
    name,
    paused: options?.paused ?? false,
    createdAt: options?.createdAt ?? 1000,
    sidebarOrder: options?.sidebarOrder
  }
})

const makeGroup = (
  uuid: string,
  name: string,
  options?: { hostId?: string; createdAt?: number; sidebarOrder?: number }
): TestEntry => ({
  kind: 'group',
  id: `${options?.hostId ?? 'local'}/${uuid}`,
  group: {
    id: uuid,
    name,
    createdAt: options?.createdAt ?? 1000,
    sidebarOrder: options?.sidebarOrder
  }
})

describe('bot-sidebar-pin normalization and persistence (R3)', () => {
  it('falls back safely to [] for missing, null, or malformed persisted values', () => {
    expect(normalizePinnedBotIds(undefined)).toEqual([])
    expect(normalizePinnedBotIds(null)).toEqual([])
    expect(normalizePinnedBotIds('local/bot-1')).toEqual([])
    expect(normalizePinnedBotIds(42)).toEqual([])
    expect(normalizePinnedBotIds({ pinnedBotIds: ['local/bot-1'] })).toEqual([])
  })

  it('trims, drops blanks and non-strings, and deduplicates preserving first-seen order', () => {
    expect(
      normalizePinnedBotIds([
        ' local/bot-a ',
        '',
        '   ',
        123,
        null,
        'local/bot-b',
        'local/bot-a',
        'runtime:peer/group-1'
      ])
    ).toEqual(['local/bot-a', 'local/bot-b', 'runtime:peer/group-1'])
  })

  it('round-trips through JSON and validates cleanly with UiUpdate RPC schema', () => {
    const saved = serializePinnedBotIds(['local/bot-1', 'local/group-2', 'local/bot-1'])
    expect(saved).toEqual(['local/bot-1', 'local/group-2'])
    expect(UiUpdate.safeParse({ pinnedBotIds: saved }).success).toBe(true)
    expect(UiUpdate.safeParse({}).success).toBe(true)

    const restored = normalizePinnedBotIds(JSON.parse(JSON.stringify(saved)))
    expect(arePinnedBotIdsEqual(restored, saved)).toBe(true)
  })
})

describe('bot-sidebar-pin toggling and append ordering', () => {
  it('appends newly pinned entries to the end so the first pinned entry stays fixed at index 0', () => {
    let pinned: string[] = []
    pinned = pinBotId(pinned, 'local/uuid-alpha')
    pinned = pinBotId(pinned, 'local/uuid-beta')
    pinned = pinBotId(pinned, 'local/uuid-gamma')
    expect(pinned).toEqual(['local/uuid-alpha', 'local/uuid-beta', 'local/uuid-gamma'])
  })

  it('keeps pin and unpin idempotent and preserves relative order', () => {
    const initial = ['local/uuid-a', 'local/uuid-b', 'local/uuid-c']
    expect(pinBotId(initial, 'local/uuid-a')).toEqual(initial)
    expect(pinBotId(initial, '   ')).toEqual(initial)
    expect(isBotPinned(initial, 'local/uuid-b')).toBe(true)
    expect(isBotPinned(initial, 'local/uuid-missing')).toBe(false)

    const afterUnpin = unpinBotId(initial, 'local/uuid-b')
    expect(afterUnpin).toEqual(['local/uuid-a', 'local/uuid-c'])
    expect(unpinBotId(afterUnpin, 'local/uuid-b')).toEqual(['local/uuid-a', 'local/uuid-c'])

    expect(togglePinnedBotId(afterUnpin, 'local/uuid-b')).toEqual([
      'local/uuid-a',
      'local/uuid-c',
      'local/uuid-b'
    ])
    expect(togglePinnedBotId(afterUnpin, 'local/uuid-a')).toEqual(['local/uuid-c'])
  })
})

describe('bot-sidebar-pin priority across all sort modes and zero-state (R6)', () => {
  const alpha = makeBot('uuid-1', 'Alpha', { createdAt: 100, sidebarOrder: 0 })
  const charlie = makeBot('uuid-2', 'Charlie', { createdAt: 300, sidebarOrder: 1 })
  const teamRoom = makeGroup('uuid-3', 'Beta Room', { createdAt: 200, sidebarOrder: 2 })
  const delta = makeBot('uuid-4', 'Delta', {
    hostId: 'runtime:remote-1',
    createdAt: 400,
    sidebarOrder: 3
  })
  const entries: TestEntry[] = [alpha, charlie, teamRoom, delta]

  const activities: Record<string, BotSidebarEntryActivity> = {
    [alpha.id]: { asleep: false, signal: null, activityAt: 100 },
    [charlie.id]: { asleep: false, signal: 'attention', activityAt: 300 },
    [teamRoom.id]: { asleep: false, signal: 'unread', activityAt: 200 },
    [delta.id]: { asleep: false, signal: 'working', activityAt: 400 }
  }
  const activityOf = (entry: TestEntry): BotSidebarEntryActivity => activities[entry.id]!

  it('passes through upstream order unchanged with no divider when pinnedBotIds is empty', () => {
    for (const { id: sortBy } of BOT_SIDEBAR_SORT_CHOICES) {
      const arranged = arrangeBotSidebarEntries(
        entries,
        { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy },
        activityOf
      )
      expect(orderBotSidebarEntriesWithPins(arranged, [])).toEqual(arranged)
      expect(withBotSidebarPinDivider([], arranged)).toEqual(arranged)
    }
  })

  it('keeps pinned bots and groups fixed at the top across manual, smart, recent, and name sorts without duplicates', () => {
    const pinnedIds = [delta.id, teamRoom.id]

    const manual = orderBotSidebarEntriesWithPins(
      arrangeBotSidebarEntries(
        entries,
        { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual' },
        activityOf
      ),
      pinnedIds
    )
    expect(manual.map((entry) => entry.id)).toEqual([delta.id, teamRoom.id, alpha.id, charlie.id])

    const smart = orderBotSidebarEntriesWithPins(
      arrangeBotSidebarEntries(
        entries,
        { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
        activityOf
      ),
      pinnedIds
    )
    expect(smart.map((entry) => entry.id)).toEqual([delta.id, teamRoom.id, charlie.id, alpha.id])

    const recent = orderBotSidebarEntriesWithPins(
      arrangeBotSidebarEntries(
        entries,
        { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' },
        activityOf
      ),
      pinnedIds
    )
    expect(recent.map((entry) => entry.id)).toEqual([delta.id, teamRoom.id, charlie.id, alpha.id])

    const byName = orderBotSidebarEntriesWithPins(
      arrangeBotSidebarEntries(
        entries,
        { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
        activityOf
      ),
      pinnedIds
    )
    expect(byName.map((entry) => entry.id)).toEqual([delta.id, teamRoom.id, alpha.id, charlie.id])

    // Unpinning delta returns it to its active sort position without touching teamRoom.
    const unpinnedDelta = unpinBotId(pinnedIds, delta.id)
    const afterUnpinRecent = orderBotSidebarEntriesWithPins(
      arrangeBotSidebarEntries(
        entries,
        { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' },
        activityOf
      ),
      unpinnedDelta
    )
    expect(afterUnpinRecent.map((entry) => entry.id)).toEqual([
      teamRoom.id,
      delta.id,
      charlie.id,
      alpha.id
    ])
  })

  it('inserts a divider only when both pinned and unpinned sections are non-empty', () => {
    const { pinned, unpinned } = partitionPinnedBotEntries(entries, [alpha.id])
    const rows = withBotSidebarPinDivider(pinned, unpinned)
    expect(rows.map((row) => row.id)).toEqual([
      alpha.id,
      BOT_SIDEBAR_PIN_DIVIDER_ID,
      charlie.id,
      teamRoom.id,
      delta.id
    ])

    // All entries pinned: no stray trailing divider.
    const allPinned = partitionPinnedBotEntries(
      entries,
      entries.map((entry) => entry.id)
    )
    expect(withBotSidebarPinDivider(allPinned.pinned, allPinned.unpinned).map((r) => r.id)).toEqual(
      entries.map((entry) => entry.id)
    )
  })

  it('preserves pinning when a bot is renamed because pinning keys on stable IDs', () => {
    const renamed = entries.map((entry) =>
      entry.kind === 'bot' && entry.id === alpha.id
        ? { ...entry, bot: { ...entry.bot, name: 'Zeta Renamed' } }
        : entry
    )
    const sortedByName = arrangeBotSidebarEntries(
      renamed,
      { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
      activityOf
    )
    const ordered = orderBotSidebarEntriesWithPins(sortedByName, [alpha.id])
    expect(ordered[0]?.id).toBe(alpha.id)
  })
})

describe('bot-sidebar-pin stale ID handling', () => {
  it('silently skips deleted or unavailable pinned IDs during render without blank rows', () => {
    const entries = [makeBot('uuid-1', 'Alpha'), makeGroup('uuid-2', 'Ops Group')]
    const { pinned, unpinned } = partitionPinnedBotEntries(entries, [
      'local/deleted-uuid',
      'local/uuid-2',
      'runtime:offline/uuid-9'
    ])
    expect(pinned.map((entry) => entry.id)).toEqual(['local/uuid-2'])
    expect(unpinned.map((entry) => entry.id)).toEqual(['local/uuid-1'])
  })

  it('treats all-stale pinned IDs as zero-state with no divider', () => {
    const entries = [makeBot('uuid-1', 'Alpha'), makeBot('uuid-2', 'Beta')]
    const { pinned, unpinned } = partitionPinnedBotEntries(entries, ['local/deleted-1'])
    expect(pinned).toEqual([])
    expect(unpinned.map((entry) => entry.id)).toEqual(['local/uuid-1', 'local/uuid-2'])
    expect(withBotSidebarPinDivider(pinned, unpinned).map((row) => row.id)).toEqual([
      'local/uuid-1',
      'local/uuid-2'
    ])
  })

  it('unpins multiple IDs cleanly while preserving the relative order of remaining entries', () => {
    const initial = ['local/uuid-a', 'local/uuid-b', 'local/uuid-c', 'local/uuid-d']
    expect(unpinBotIds(initial, ['local/uuid-b', ' local/uuid-d ', 'local/missing'])).toEqual([
      'local/uuid-a',
      'local/uuid-c'
    ])
    expect(unpinBotIds(initial, ['local/missing', ''])).toEqual(initial)
  })
})

describe('bot-sidebar-pin drag-reorder domains and cross-group boundary protection', () => {
  const entries = [
    makeBot('pin-1', 'Pin One', { sidebarOrder: 2 }),
    makeBot('pin-2', 'Pin Two', { sidebarOrder: 0 }),
    makeBot('pin-3', 'Pin Three', { sidebarOrder: 1 }),
    makeBot('free-1', 'Free One', { sidebarOrder: 0 }),
    makeGroup('free-2', 'Free Group', { sidebarOrder: 1 })
  ]

  it('separates visible entries into disjoint pinned and unpinned drag domains', () => {
    const domains = getBotSidebarDragDomains(entries, ['local/pin-1', 'local/pin-2', 'local/pin-3'])
    expect(domains.pinnedIds).toEqual(['local/pin-1', 'local/pin-2', 'local/pin-3'])
    expect(domains.unpinnedIds).toEqual(['local/free-1', 'local/free-2'])
    expect(isCrossGroupBotDrag('local/pin-1', 'local/pin-2', domains.pinnedSet)).toBe(false)
    expect(isCrossGroupBotDrag('local/free-1', 'local/free-2', domains.pinnedSet)).toBe(false)
    expect(isCrossGroupBotDrag('local/pin-1', 'local/free-1', domains.pinnedSet)).toBe(true)
    expect(isCrossGroupBotDrag('local/free-2', 'local/pin-3', domains.pinnedSet)).toBe(true)
  })

  it('reorders within the pinned group and blocks cross-group drags', () => {
    const pinned = ['local/pin-1', 'local/pin-2', 'local/pin-3']
    expect(reorderPinnedBotIds(pinned, 'local/pin-3', 0)).toEqual([
      'local/pin-3',
      'local/pin-1',
      'local/pin-2'
    ])
    expect(reorderPinnedBotIds(pinned, 'local/pin-1', 3)).toEqual([
      'local/pin-2',
      'local/pin-3',
      'local/pin-1'
    ])
    // Unpinned entry cannot be inserted into pinned list via reorder.
    expect(reorderPinnedBotIds(pinned, 'local/free-1', 0)).toEqual(pinned)
  })

  it('preserves hidden or offline pinned IDs in their slots when reordering visible pinned items', () => {
    const allPinned = ['local/pin-1', 'runtime:offline/hidden', 'local/pin-2', 'local/pin-3']
    const visiblePinned = ['local/pin-1', 'local/pin-2', 'local/pin-3']
    expect(reorderPinnedBotIds(allPinned, 'local/pin-3', 0, visiblePinned)).toEqual([
      'local/pin-3',
      'runtime:offline/hidden',
      'local/pin-1',
      'local/pin-2'
    ])
  })

  it('applies drag-commit slot updates atomically to pinned items while preserving hidden IDs', () => {
    const allPinned = ['local/pin-1', 'runtime:offline/hidden', 'local/pin-2', 'local/pin-3']
    const visiblePinned = ['local/pin-1', 'local/pin-2', 'local/pin-3']
    const slotUpdates = new Map<string, number>([
      ['local/pin-2', 0],
      ['local/pin-1', 1]
    ])
    expect(applyPinnedOrderUpdates(allPinned, visiblePinned, slotUpdates)).toEqual([
      'local/pin-2',
      'runtime:offline/hidden',
      'local/pin-1',
      'local/pin-3'
    ])
  })
})
