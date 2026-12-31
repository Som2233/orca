// Expandable thin divider inserted after automatic or manual conversation organization (Module 1).
import { useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronUp, Sparkles } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { ConsoleRotationSummaryView } from '../../../bots/primary-console-client'

export function NativeChatOrganizedDivider({
  summary
}: {
  summary?: ConsoleRotationSummaryView | null
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const activeTasks = summary?.activeTasks ?? []
  const recentHighlights = summary?.recentHighlights ?? []
  const preservedRulesCount = summary?.preservedRulesCount ?? 1

  return (
    <div data-native-chat-organized-divider="" className="my-3 flex flex-col items-center gap-2">
      <div
        role="separator"
        aria-label={t(
          'bots.console.organizedDivider.label',
          'Conversation organized · Kept recent highlights and active tasks'
        )}
        className="flex w-full items-center justify-center gap-2.5 text-xs text-chat-foreground-faint"
      >
        <span
          aria-hidden
          className="h-px flex-1 max-w-16 bg-linear-to-r from-transparent to-foreground/20 dark:to-foreground/15"
        />
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Sparkles className="size-3 shrink-0" aria-hidden />
          <span className="truncate">
            {t(
              'bots.console.organizedDivider.label',
              'Conversation organized · Kept recent highlights and active tasks'
            )}
          </span>
          <button
            type="button"
            data-organized-divider-toggle=""
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-chat-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded
              ? t('bots.console.organizedDivider.hideSummary', 'Hide summary')
              : t('bots.console.organizedDivider.viewSummary', 'View summary')}
            {expanded ? (
              <ChevronUp className="size-3" aria-hidden />
            ) : (
              <ChevronDown className="size-3" aria-hidden />
            )}
          </button>
        </span>
        <span
          aria-hidden
          className="h-px flex-1 max-w-16 bg-linear-to-l from-transparent to-foreground/20 dark:to-foreground/15"
        />
      </div>

      {expanded ? (
        <div
          data-organized-divider-details=""
          className="w-full max-w-(--chat-content-max-width) space-y-2.5 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground"
        >
          <div className="flex items-center gap-1.5 text-foreground">
            <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
            <span className="font-medium">
              {t(
                'bots.console.organizedDivider.rulesKept',
                'Core rules and project guardrails preserved ({{count}} rule sets)',
                { count: preservedRulesCount }
              )}
            </span>
          </div>

          <div className="space-y-1">
            <div className="text-2xs font-medium text-chat-foreground">
              {t('bots.console.organizedDivider.activeTasksHeading', 'Active tasks still tracked')}
            </div>
            {activeTasks.length > 0 ? (
              <ul className="list-disc space-y-0.5 pl-4">
                {activeTasks.map((task) => (
                  <li key={task}>{task}</li>
                ))}
              </ul>
            ) : (
              <p className="text-2xs">
                {t(
                  'bots.console.organizedDivider.noActiveTasks',
                  'No delegated tasks in flight at organization time.'
                )}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <div className="text-2xs font-medium text-chat-foreground">
              {t(
                'bots.console.organizedDivider.highlightsHeading',
                'Recent highlights carried over'
              )}
            </div>
            {recentHighlights.length > 0 ? (
              <ul className="list-disc space-y-0.5 pl-4">
                {recentHighlights.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-2xs">
                {t(
                  'bots.console.organizedDivider.defaultHighlights',
                  'Recent conversation context and pending replies remain seamlessly connected.'
                )}
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
