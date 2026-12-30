// Reusable presentational blocks for LongTermProjectDetail (guardrail banner, subtask badges, resource rows).
import { CircleDashed, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { LongTermProgramSummaryView, ProgramSubtaskNaturalStatus } from './programs-client'

export function SubtaskStatusBadge({
  status
}: {
  status: ProgramSubtaskNaturalStatus
}): React.JSX.Element {
  const t = useTranslate()
  switch (status) {
    case 'auto_checked':
      return (
        <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300">
          {t('programs.subtask.autoChecked', 'Auto-checked')}
        </span>
      )
    case 'in_progress':
      return (
        <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-2xs font-medium text-sky-700 dark:text-sky-300">
          {t('programs.subtask.inProgress', 'In progress')}
        </span>
      )
    case 'needs_you':
      return (
        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-2xs font-medium text-amber-700 dark:text-amber-300">
          {t('programs.subtask.needsYou', 'Needs you')}
        </span>
      )
    case 'done':
      return (
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
          {t('programs.subtask.done', 'Done')}
        </span>
      )
    case 'waiting_prev':
      return (
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
          {t('programs.subtask.waitingPrev', 'Waiting for previous step')}
        </span>
      )
  }
}

export function PhaseGuardrailBanner({
  program
}: {
  program: LongTermProgramSummaryView
}): React.JSX.Element {
  const t = useTranslate()
  const { phase } = program.manifest
  if (phase === 'observe') {
    return (
      <div
        data-program-guardrail="observe"
        className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-200"
      >
        <ShieldAlert
          className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {t('programs.guardrail.observeTitle', 'Trial · Read-only protection is active')}
          </p>
          <p className="mt-0.5 opacity-90">
            {t(
              'programs.guardrail.observeBody',
              'Write operations are locked underneath. Assistants only inspect, track, and report findings without making changes.'
            )}
          </p>
        </div>
      </div>
    )
  }
  if (phase === 'active') {
    return (
      <div
        data-program-guardrail="active"
        className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-950 dark:text-emerald-200"
      >
        <ShieldCheck
          className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {t('programs.guardrail.activeTitle', 'Running under project guardrails')}
          </p>
          <p className="mt-0.5 opacity-90">
            {t(
              'programs.guardrail.activeBody',
              'Routine tasks proceed automatically within your project rules. High-risk operations and external messages still require your local confirmation.'
            )}
          </p>
        </div>
      </div>
    )
  }
  return (
    <div
      data-program-guardrail={phase}
      className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground"
    >
      <CircleDashed className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>
        {phase === 'setup'
          ? t(
              'programs.guardrail.setupBody',
              'Project is still being prepared. Enter read-only trial mode when you are ready for assistants to start monitoring.'
            )
          : t(
              'programs.guardrail.archivedBody',
              'This project is archived. Historical deliverables and rules remain read-only.'
            )}
      </p>
    </div>
  )
}

export function ResourceRow({
  icon,
  label,
  tag
}: {
  icon: React.ReactNode
  label: string
  tag: string
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-muted-foreground">{icon}</span>
        <span className="truncate text-foreground" title={label}>
          {label}
        </span>
      </div>
      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
        {tag}
      </span>
    </div>
  )
}
