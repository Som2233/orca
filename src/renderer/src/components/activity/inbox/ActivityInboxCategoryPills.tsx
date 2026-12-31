// Three intuitive top-level filter pills for the unified Inbox (All / Waiting for you / Background records) (Module 2).
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type InboxCategoryPill = 'all' | 'waiting' | 'background'

export function ActivityInboxCategoryPills({
  value,
  onChange,
  waitingCount,
  backgroundCount
}: {
  value: InboxCategoryPill
  onChange: (next: InboxCategoryPill) => void
  waitingCount: number
  backgroundCount: number
}): React.JSX.Element {
  const t = useTranslate()
  const items: readonly { id: InboxCategoryPill; label: string; count?: number }[] = [
    { id: 'all', label: t('activityInbox.harness.filter.all', 'All') },
    {
      id: 'waiting',
      label: t('activityInbox.harness.filter.waiting', 'Waiting for you'),
      count: waitingCount > 0 ? waitingCount : undefined
    },
    {
      id: 'background',
      label: t('activityInbox.harness.filter.background', 'Background records'),
      count: backgroundCount > 0 ? backgroundCount : undefined
    }
  ]

  return (
    <div
      role="tablist"
      aria-label={t('activityInbox.harness.filter.ariaLabel', 'Inbox categories')}
      data-activity-inbox-category-pills=""
      className="flex shrink-0 items-center gap-1 px-2 pt-1 pb-1"
    >
      {items.map((pill) => {
        const active = value === pill.id
        return (
          <button
            key={pill.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-inbox-category-pill={pill.id}
            onClick={() => onChange(pill.id)}
            className={cn(
              'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full px-2.5 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-foreground text-background'
                : 'bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
          >
            <span>{pill.label}</span>
            {pill.count !== undefined ? (
              <span
                className={cn(
                  'rounded-full px-1 text-[10px] tabular-nums',
                  active
                    ? 'bg-background/20 text-background'
                    : pill.id === 'waiting'
                      ? 'bg-agent-question/15 text-agent-question-text'
                      : 'bg-background/80 text-muted-foreground'
                )}
              >
                {pill.count}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
