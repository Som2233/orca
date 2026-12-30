import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { ProgramLifecyclePhase } from '#shared/programs/standing-program-types'
import type { LongTermProgramSummaryView } from './programs-client'

export function ProgramPhaseTransitionDialog({
  program,
  targetPhase,
  busy,
  onCancel,
  onConfirm
}: {
  program: LongTermProgramSummaryView | null
  targetPhase: ProgramLifecyclePhase | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const open = Boolean(program && targetPhase)

  const title =
    targetPhase === 'active'
      ? t('programs.transition.toActiveTitle', 'Switch to running mode?')
      : targetPhase === 'observe'
        ? t('programs.transition.toObserveTitle', 'Switch back to read-only trial mode?')
        : t('programs.transition.toArchivedTitle', 'Archive this long-term project?')

  const description =
    targetPhase === 'active'
      ? t(
          'programs.transition.toActiveDesc',
          'Routine work within the project rules will run automatically. High-risk changes and external messages will still require your local confirmation.'
        )
      : targetPhase === 'observe'
        ? t(
            'programs.transition.toObserveDesc',
            'Write actions will be locked immediately. Assistants will only monitor, inspect, and report back without changing files or accounts.'
          )
        : t(
            'programs.transition.toArchivedDesc',
            'Scheduled work for this project will stop while keeping its deliverables and history available for reference.'
          )

  const confirmLabel =
    targetPhase === 'active'
      ? t('programs.transition.confirmActive', 'Switch to running')
      : targetPhase === 'observe'
        ? t('programs.transition.confirmObserve', 'Switch to read-only')
        : t('programs.transition.confirmArchive', 'Archive project')

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onCancel() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="mb-1 flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-2xs font-medium text-amber-700 dark:text-amber-300">
              <Lock className="size-3" aria-hidden />
              {t('programs.localConfirmBadge', 'Local confirmation only')}
            </span>
          </div>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {program ? `${program.manifest.title} — ${description}` : description}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant={targetPhase === 'archived' ? 'destructive' : 'default'}
            size="sm"
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
