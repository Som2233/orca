// Minimalist top-right "Context space XX%" ring capsule & organization popover for the Primary Bot chat (Module 1).
import { useState } from 'react'
import { CheckCircle2, Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  rotatePrimaryContextNow,
  usePrimaryConsoleSnapshot
} from '../../../bots/primary-console-client'

const WARN_PERCENT_THRESHOLD = 75
const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

async function runPrimaryContextRotation(
  sessionId: string
): Promise<'rotated' | 'busy' | 'failed'> {
  try {
    const result = await rotatePrimaryContextNow(sessionId)
    return result.rotated ? 'rotated' : 'busy'
  } catch {
    return 'failed'
  }
}

export function PrimaryContextSpaceCapsule({
  sessionId
}: {
  sessionId: string
}): React.JSX.Element {
  const t = useTranslate()
  const snapshot = usePrimaryConsoleSnapshot(sessionId)
  const [open, setOpen] = useState(false)
  const [organizing, setOrganizing] = useState(false)

  const ctx = snapshot.context
  const usagePercent = Math.min(100, Math.max(0, ctx?.usagePercent ?? 0))
  const highUsage = usagePercent >= WARN_PERCENT_THRESHOLD
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - usagePercent / 100)
  const activeDelegations = ctx?.activeDelegationsCount ?? 0

  const handleOrganizeNow = async (): Promise<void> => {
    if (organizing) {
      return
    }
    setOrganizing(true)
    const outcome = await runPrimaryContextRotation(sessionId)
    setOrganizing(false)
    if (outcome === 'rotated') {
      toast.success(
        t(
          'bots.console.contextSpace.organizedToast',
          'Conversation organized while keeping recent highlights and active tasks.'
        )
      )
      setOpen(false)
    } else if (outcome === 'busy') {
      toast.info(
        t(
          'bots.console.contextSpace.busyToast',
          'Conversation is currently busy. Try organizing again in a moment.'
        )
      )
    } else {
      toast.error(
        t('bots.console.contextSpace.failedToast', 'Could not organize conversation right now.')
      )
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-primary-context-space-capsule=""
          data-high-usage={highUsage ? 'true' : undefined}
          className={cn(
            'inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full border px-2 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
            highUsage
              ? 'border-amber-500/45 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
              : 'border-border/60 bg-background/60 text-muted-foreground hover:bg-accent hover:text-foreground'
          )}
          aria-label={t('bots.console.contextSpace.pill', 'Conversation space {{percent}}%', {
            percent: usagePercent
          })}
        >
          <svg className="size-3.5 shrink-0 -rotate-90" viewBox="0 0 14 14" aria-hidden="true">
            <circle
              cx="7"
              cy="7"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeWidth="1.75"
            />
            <circle
              cx="7"
              cy="7"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeDashoffset}
            />
          </svg>
          <span className="tabular-nums">
            {t('bots.console.contextSpace.pill', 'Conversation space {{percent}}%', {
              percent: usagePercent
            })}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        data-primary-context-space-popover=""
        className="w-76 space-y-3 p-3.5 text-xs"
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">
              {t('bots.console.contextSpace.title', 'Conversation space')}
            </span>
            <span
              className={cn(
                'font-semibold tabular-nums',
                highUsage ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'
              )}
            >
              {usagePercent}%
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                'h-full rounded-full transition-all',
                highUsage ? 'bg-amber-500' : 'bg-primary/75'
              )}
              style={{ width: `${usagePercent}%` }}
            />
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg bg-muted/40 p-2.5 text-2xs text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <span>{t('bots.console.contextSpace.autoOrganizeLabel', 'Auto-organize')}</span>
            <span className="font-medium text-foreground">
              {t('bots.console.contextSpace.autoOrganizeOn', 'Runs when idle and long')}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>{t('bots.console.contextSpace.rulesLabel', 'Rules & background')}</span>
            <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="size-3" aria-hidden />
              {t('bots.console.contextSpace.rulesPreserved', 'Always preserved')}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>{t('bots.console.contextSpace.delegationsLabel', 'Active delegated tasks')}</span>
            <span className="font-medium tabular-nums text-foreground">{activeDelegations}</span>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant={highUsage ? 'default' : 'outline'}
          data-primary-context-organize-now=""
          disabled={organizing}
          className="w-full justify-center gap-1.5 text-xs"
          onClick={() => void handleOrganizeNow()}
        >
          {organizing ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Sparkles className="size-3.5" aria-hidden />
          )}
          {organizing
            ? t('bots.console.contextSpace.organizing', 'Organizing conversation…')
            : t(
                'bots.console.contextSpace.organizeNow',
                'Organize conversation now (keep recent highlights & tasks)'
              )}
        </Button>
      </PopoverContent>
    </Popover>
  )
}
