// Expandable Q2/Q3 details drawer for QuietSupervisorPanel (SRC-35).
import { useTranslate } from '@/i18n/use-translate'
import type { QuietSupervisorSnapshotView } from './quiet-supervisor-client'

export function QuietSupervisorDetailsGrid({
  snapshot
}: {
  snapshot: QuietSupervisorSnapshotView
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <div
      data-supervisor-details=""
      className="mt-2 grid gap-2 border-t border-border/60 pt-2 text-xs md:grid-cols-2"
    >
      <div className="space-y-1">
        <p className="text-2xs font-medium text-muted-foreground">
          {t('orchestration.supervisor.q2Title', 'Active load & memory watermarks')}
        </p>
        {snapshot.activeLeases.map((lease) => (
          <div
            key={lease.askId}
            className="flex items-center justify-between gap-2 rounded border border-border/60 bg-card/60 px-2 py-1"
          >
            <span className="truncate font-medium text-foreground">{lease.targetBot}</span>
            <span className="shrink-0 text-2xs text-muted-foreground">
              {lease.surfaceLockKey ?? lease.primarySurfaceKind} · {lease.state}
            </span>
          </div>
        ))}
        {snapshot.memoryWatermarks.scopes.map((wm) => (
          <div
            key={wm.scope}
            className="flex items-center justify-between gap-2 rounded border border-border/60 bg-card/60 px-2 py-1"
          >
            <span className="truncate text-foreground">{wm.scope}</span>
            <span className="shrink-0 tabular-nums text-2xs text-muted-foreground">
              {t(
                'orchestration.supervisor.scopeWatermarkValue',
                'SCOPE {{lines}}/{{maxLines}} · Wiki {{pages}}/{{maxPages}}',
                {
                  lines: wm.indexLines,
                  maxLines: wm.maxIndexLines,
                  pages: wm.wikiPages,
                  maxPages: wm.maxWikiPages
                }
              )}
            </span>
          </div>
        ))}
      </div>

      <div className="space-y-1">
        <p className="text-2xs font-medium text-muted-foreground">
          {t('orchestration.supervisor.q3Title', 'Coalesced briefings')}
        </p>
        {snapshot.coalescedBriefings.length === 0 ? (
          <p className="text-2xs text-muted-foreground">
            {t('orchestration.supervisor.noBriefings', 'No coalesced briefings.')}
          </p>
        ) : (
          snapshot.coalescedBriefings.map((briefing) => (
            <div
              key={briefing.intentId}
              className="rounded border border-border/60 bg-card/60 px-2 py-1"
            >
              <p className="line-clamp-2 text-xs text-foreground">{briefing.renderedBody}</p>
              <p className="mt-0.5 text-2xs text-muted-foreground">
                {briefing.targetChannelAnchor} · {briefing.severity}
              </p>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
