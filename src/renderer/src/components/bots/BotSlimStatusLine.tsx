import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { SubBotNaturalStatus } from '#shared/bots/bot-natural-status'

/** Compact natural-language status row rendered below slim sub-bots in the left sidebar. */
export function BotSlimStatusLine({
  status,
  hostPill
}: {
  status: SubBotNaturalStatus
  hostPill: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const dotClass =
    status.kind === 'auth_challenge'
      ? 'size-1.5 shrink-0 rounded-full bg-amber-500'
      : status.kind === 'working'
        ? 'size-1.5 shrink-0 rounded-full bg-blue-500'
        : 'size-1.5 shrink-0 rounded-full bg-muted-foreground/40'
  const textClass =
    status.kind === 'auth_challenge'
      ? 'min-w-0 flex-1 truncate font-medium text-amber-600 dark:text-amber-400'
      : 'min-w-0 flex-1 truncate'
  const label =
    status.kind === 'auth_challenge'
      ? t('bots.console.status.needsVerification', 'Needs verification')
      : status.kind === 'working'
        ? status.taskTitle
          ? t('bots.console.status.workingOn', 'Working on: {{title}}', {
              title: status.taskTitle
            })
          : t('bots.console.status.workingFallback', 'Working on delegated task')
        : t('bots.console.status.idle', 'Idle')

  return (
    <div
      data-subbot-natural-status={status.kind}
      className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground"
    >
      {hostPill}
      <span aria-hidden className={dotClass} />
      <span className={textClass}>{label}</span>
    </div>
  )
}
