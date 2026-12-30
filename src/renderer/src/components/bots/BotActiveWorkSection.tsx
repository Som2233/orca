// Right sidebar Home section displaying active delegated/running tasks for the inspected bot,
// bridging the "No items yet" gap and providing one-click standalone window monitoring (Module 1).
import { AlertTriangle, ArrowUpRight, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import { openBotStandaloneWindow } from './open-bot-standalone-window'
import type { ConsoleBotActiveTaskView } from './primary-console-client'

function formatElapsedDuration(
  startedAt: number,
  now: number,
  t: ReturnType<typeof useTranslate>
): string {
  const diffSec = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (diffSec < 60) {
    return t('bots.console.activeWork.justStarted', 'just started')
  }
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) {
    return t('bots.console.activeWork.runningMinutes', 'running {{count}} min', { count: mins })
  }
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (remMins === 0) {
    return t('bots.console.activeWork.runningHours', 'running {{hours}}h', { hours })
  }
  return t('bots.console.activeWork.runningHoursMinutes', 'running {{hours}}h {{minutes}}m', {
    hours,
    minutes: remMins
  })
}

export function BotActiveWorkSection({
  bot,
  tasks
}: {
  bot: Bot
  tasks: readonly ConsoleBotActiveTaskView[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const now = useNow(30_000, tasks.length > 0)

  if (tasks.length === 0) {
    return null
  }

  return (
    <section
      data-bot-active-work-section=""
      aria-label={t('bots.console.activeWork.heading', 'Currently working on')}
      className="flex flex-col gap-2 px-1"
    >
      <div className="flex items-center justify-between px-1">
        <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('bots.console.activeWork.heading', 'Currently working on')}
        </span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground">
          {tasks.length}
        </span>
      </div>

      <div className="flex flex-col gap-2">
        {tasks.map((task) => {
          const elapsed = formatElapsedDuration(task.startedAt, now, t)
          const sourceLabel = task.delegatedByPrimary
            ? t(
                'bots.console.activeWork.delegatedByPrimary',
                'Delegated by Primary · {{elapsed}}',
                {
                  elapsed
                }
              )
            : t('bots.console.activeWork.selfStarted', 'Active task · {{elapsed}}', { elapsed })
          const displayTitle =
            task.title ?? t('bots.console.activeWork.untitledTask', 'Handling delegated task')
          const progress = task.needsVerification
            ? t(
                'bots.console.activeWork.verificationHint',
                'Paused for login or security verification. Open the window to verify and continue.'
              )
            : (task.progressText ??
              t('bots.console.activeWork.defaultProgress', 'Executing steps in the background'))

          return (
            <div
              key={task.id}
              data-bot-active-work-card={task.id}
              data-needs-verification={task.needsVerification ? 'true' : undefined}
              className={cn(
                'flex flex-col gap-2 rounded-xl border p-3 text-xs shadow-2xs transition-colors',
                task.needsVerification
                  ? 'border-amber-500/45 bg-amber-500/10'
                  : 'border-border/80 bg-card/85'
              )}
            >
              <div className="flex items-start gap-2">
                {task.needsVerification ? (
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" aria-hidden />
                ) : (
                  <Loader2
                    className="mt-0.5 size-3.5 shrink-0 animate-spin text-blue-500"
                    aria-hidden
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium leading-snug text-foreground">{displayTitle}</div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">{sourceLabel}</div>
                </div>
              </div>

              <p
                className={cn(
                  'leading-relaxed',
                  task.needsVerification
                    ? 'text-amber-800 dark:text-amber-200'
                    : 'text-muted-foreground'
                )}
              >
                {progress}
              </p>

              <Button
                type="button"
                variant={task.needsVerification ? 'default' : 'outline'}
                size="xs"
                data-bot-open-standalone-window={task.id}
                className={cn(
                  'w-full justify-center gap-1 text-xs',
                  task.needsVerification &&
                    'bg-amber-500 text-amber-950 hover:bg-amber-500/90 dark:bg-amber-400 dark:text-amber-950'
                )}
                onClick={() => {
                  void openBotStandaloneWindow({
                    bot,
                    chatId: task.chatId,
                    taskTitle: displayTitle,
                    needsVerification: task.needsVerification
                  })
                }}
              >
                <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
                {task.needsVerification
                  ? t('bots.console.activeWork.openVerify', 'Open window to help verify')
                  : t('bots.console.activeWork.openLiveWindow', 'Watch live in new window')}
              </Button>
            </div>
          )
        })}
      </div>
    </section>
  )
}
