// Compact project ownership badge for Right Sidebar item rows & bidirectional banner for item detail (Module 3.2).
import { ChevronRight, ShieldCheck } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  formatProgramPhaseLabel,
  openLongTermProgram,
  programPhaseDotClass,
  useLongTermPrograms
} from '@/components/programs/programs-client'
import { shortProgramLabel } from './BotItemsProgramFilterBar'

/** Compact inline pill shown on each BotItemRow naming its parent long-term project or "One-off". */
export function BotItemProgramBadge({
  programId
}: {
  programId?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const { programs } = useLongTermPrograms()
  const program = programId
    ? (programs.find((entry) => entry.programId === programId) ?? null)
    : null

  if (program) {
    return (
      <span
        data-bot-item-program-badge={program.programId}
        title={program.manifest.title}
        className="max-w-24 shrink-0 truncate rounded bg-sky-500/12 px-1.5 py-px text-2xs font-medium text-sky-700 dark:text-sky-300"
      >
        {shortProgramLabel(program.manifest.title, 10)}
      </span>
    )
  }
  return (
    <span
      data-bot-item-program-badge="adhoc"
      className="shrink-0 rounded bg-muted px-1.5 py-px text-2xs text-muted-foreground"
    >
      {t('programs.rightbar.adhocTag', 'One-off')}
    </span>
  )
}

/** Bidirectional link strip shown below the title in single BotItemHeader detail view. */
export function BotItemProgramBanner({
  programId
}: {
  programId?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const { programs } = useLongTermPrograms()
  const program = programId
    ? (programs.find((entry) => entry.programId === programId) ?? null)
    : null

  if (!program) {
    return (
      <div data-bot-item-program-banner="adhoc" className="mt-1.5 text-2xs text-muted-foreground">
        {t('programs.itemDetail.adhocScope', 'Scope: One-off item')}
      </div>
    )
  }

  return (
    <button
      type="button"
      data-bot-item-program-banner={program.programId}
      onClick={() => openLongTermProgram(program.programId)}
      className="mt-2 flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-left text-2xs text-foreground transition-colors hover:bg-amber-500/15"
    >
      <ShieldCheck className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">
          {t('programs.itemDetail.programPrefix', 'Long-term project (rules active)')}
        </span>
        {' · '}
        <span>{program.manifest.title}</span>
        {' · '}
        <span className="inline-flex items-center gap-1">
          <span
            aria-hidden
            className={cn(
              'inline-block size-1.5 rounded-full',
              programPhaseDotClass(program.manifest.phase)
            )}
          />
          {formatProgramPhaseLabel(program, t, 'compact')}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center font-medium text-amber-700 dark:text-amber-300">
        {t('programs.itemDetail.openWidescreen', 'Open view')}
        <ChevronRight className="size-3" aria-hidden />
      </span>
    </button>
  )
}
