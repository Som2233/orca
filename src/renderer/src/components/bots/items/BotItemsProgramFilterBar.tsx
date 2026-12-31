// Project filter capsule bar for Right Sidebar Items (Module 3.2):
// Filters items by 'all', a specific long-term programId, or 'adhoc' (legacy/one-off items).
import { useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  useLongTermPrograms,
  type LongTermProgramSummaryView
} from '@/components/programs/programs-client'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { BOT_ITEM_GROUP_IDS, type BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import type { BotItemsShownList } from './use-bot-items-shown-list'

export type BotItemsProgramFilter = 'all' | 'adhoc' | `program:${string}`

export function matchesProgramFilter(
  item: Pick<BotItem, 'programId'>,
  filter: BotItemsProgramFilter
): boolean {
  if (filter === 'all') {
    return true
  }
  if (filter === 'adhoc') {
    return !item.programId
  }
  return item.programId === filter.slice('program:'.length)
}

export function filterBotItemGroupsByProgram(
  groups: BotItemGroups,
  filter: BotItemsProgramFilter
): BotItemGroups {
  if (filter === 'all') {
    return groups
  }
  const next: BotItemGroups = {
    needs_you: [],
    working: [],
    waiting: [],
    planned: [],
    snoozed: [],
    stale: [],
    closed: []
  }
  for (const id of BOT_ITEM_GROUP_IDS) {
    next[id] = groups[id].filter((item) => matchesProgramFilter(item, filter))
  }
  return next
}

export function shortProgramLabel(title: string, maxLen = 14): string {
  const trimmed = title.trim()
  return trimmed.length <= maxLen ? trimmed : `${trimmed.slice(0, maxLen - 1)}…`
}

/**
 * Applies the selected long-term project filter to `BotItemsShownList`, automatically falling back
 * to `'all'` when the chosen project is archived or removed, and syncing `closedTotal` so group
 * counts and Up/Down detail walking match the visible rows.
 */
export function useProgramFilteredBotItemsList(
  list: BotItemsShownList,
  programFilter: BotItemsProgramFilter,
  onResetToAll: () => void
): {
  effectiveProgramFilter: BotItemsProgramFilter
  filteredList: BotItemsShownList
  programFiltered: boolean
} {
  const { programs, loaded } = useLongTermPrograms()
  const activeProgramIds = useMemo(
    () =>
      new Set(
        programs
          .filter((program) => program.manifest.phase !== 'archived')
          .map((program) => program.programId)
      ),
    [programs]
  )

  const staleSelection =
    loaded &&
    programFilter.startsWith('program:') &&
    !activeProgramIds.has(programFilter.slice('program:'.length))

  useEffect(() => {
    if (staleSelection) {
      onResetToAll()
    }
  }, [staleSelection, onResetToAll])

  const effectiveProgramFilter: BotItemsProgramFilter = staleSelection ? 'all' : programFilter
  const filteredList = useMemo<BotItemsShownList>(() => {
    if (effectiveProgramFilter === 'all') {
      return list
    }
    const groups = filterBotItemGroupsByProgram(list.groups, effectiveProgramFilter)
    return {
      ...list,
      shown: list.shown.filter((item) => matchesProgramFilter(item, effectiveProgramFilter)),
      groups,
      closedTotal: groups.closed.length,
      loadMoreClosed: null
    }
  }, [list, effectiveProgramFilter])

  return {
    effectiveProgramFilter,
    filteredList,
    programFiltered: effectiveProgramFilter !== 'all'
  }
}

export function BotItemsProgramFilterBar({
  value,
  onChange,
  hasItems
}: {
  value: BotItemsProgramFilter
  onChange: (next: BotItemsProgramFilter) => void
  hasItems: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { programs } = useLongTermPrograms()
  const activePrograms: LongTermProgramSummaryView[] = programs.filter(
    (program) => program.manifest.phase !== 'archived'
  )

  if (!hasItems && activePrograms.length === 0) {
    return null
  }

  const pillClass = (active: boolean): string =>
    cn(
      'shrink-0 cursor-pointer rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors',
      active
        ? 'border-foreground/20 bg-foreground text-background'
        : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
    )

  return (
    <div
      role="tablist"
      aria-label={t('programs.rightbar.filterAria', 'Filter items by project')}
      data-bot-items-program-filter=""
      className="flex flex-wrap items-center gap-1 px-0.5"
    >
      <button
        type="button"
        role="tab"
        aria-selected={value === 'all'}
        data-program-filter-pill="all"
        onClick={() => onChange('all')}
        className={pillClass(value === 'all')}
      >
        {t('programs.rightbar.filterAll', 'All')}
      </button>
      {activePrograms.map((program) => {
        const key: BotItemsProgramFilter = `program:${program.programId}`
        const active = value === key
        return (
          <button
            key={program.programId}
            type="button"
            role="tab"
            aria-selected={active}
            data-program-filter-pill={program.programId}
            title={program.manifest.title}
            onClick={() => onChange(key)}
            className={pillClass(active)}
          >
            {shortProgramLabel(program.manifest.title)}
          </button>
        )
      })}
      <button
        type="button"
        role="tab"
        aria-selected={value === 'adhoc'}
        data-program-filter-pill="adhoc"
        onClick={() => onChange('adhoc')}
        className={pillClass(value === 'adhoc')}
      >
        {t('programs.rightbar.adhocTag', 'One-off')}
      </button>
    </div>
  )
}
