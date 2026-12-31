// Compact top Long-Term Projects quick-jump section in Right Sidebar Home (Module 3.2).
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  formatProgramPhaseLabel,
  openLongTermProgram,
  programPhaseBadgeClass,
  programPhaseDotClass,
  useLongTermPrograms
} from '@/components/programs/programs-client'

export function BotProgramsQuickSection(): React.JSX.Element | null {
  const t = useTranslate()
  const { programs } = useLongTermPrograms()
  const activePrograms = programs.filter((program) => program.manifest.phase !== 'archived')

  if (activePrograms.length === 0) {
    return null
  }

  return (
    <section
      data-bot-programs-quick=""
      className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/25 p-2"
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-2xs font-semibold text-foreground">
          {t('programs.rightbar.quickHeading', '📌 Long-term projects')}
        </span>
        <button
          type="button"
          onClick={() => openLongTermProgram(activePrograms[0]?.programId ?? null)}
          className="cursor-pointer text-2xs text-muted-foreground hover:text-foreground"
        >
          {t('programs.rightbar.openAll', 'View all')}
        </button>
      </div>
      <div className="flex flex-col gap-1">
        {activePrograms.slice(0, 5).map((program) => (
          <button
            key={program.programId}
            type="button"
            data-bot-program-quick-row={program.programId}
            onClick={() => openLongTermProgram(program.programId)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent"
          >
            <span
              aria-hidden
              className={cn(
                'size-2 shrink-0 rounded-full',
                programPhaseDotClass(program.manifest.phase)
              )}
            />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {program.manifest.title}
            </span>
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-2xs font-medium',
                programPhaseBadgeClass(program.manifest.phase)
              )}
            >
              <span>{formatProgramPhaseLabel(program, t, 'compact')}</span>
              <ChevronRight className="size-2.5" aria-hidden />
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}
