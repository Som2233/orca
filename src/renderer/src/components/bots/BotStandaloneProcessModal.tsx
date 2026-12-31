// Non-destructive modal fallback for viewing a sub-bot's live execution process on Web/Mobile without leaving Primary Bot chat.
import { AlertTriangle, ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { BotAvatar } from './avatars/BotAvatar'
import { openBotSession } from './bot-session-open'
import { closeStandaloneBotModal, useStandaloneBotModalState } from './open-bot-standalone-window'
import { usePrimaryConsoleSnapshot } from './primary-console-client'

export function BotStandaloneProcessModal(): React.JSX.Element | null {
  const t = useTranslate()
  const modal = useStandaloneBotModalState()
  const snapshot = usePrimaryConsoleSnapshot()

  if (!modal) {
    return null
  }

  const botSummary = snapshot.bots.find((entry) => entry.botId === modal.bot.id) ?? null
  const tasks = botSummary?.activeTasks ?? []
  const openFullConversation = (): void => {
    const targetBot = modal.bot
    const targetChatId = modal.chatId
    closeStandaloneBotModal()
    if (targetChatId && targetChatId !== targetBot.chatSessionId) {
      openBotSession(targetBot, targetChatId)
    } else {
      void openBotHomeTab(targetBot)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && closeStandaloneBotModal()}>
      <DialogContent
        data-bot-standalone-process-modal=""
        className="max-w-lg gap-3 p-4"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0">
          <div className="flex min-w-0 items-center gap-2.5">
            <BotAvatar bot={modal.bot} className="size-8 shrink-0 rounded-md text-sm" />
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm font-semibold">{modal.bot.name}</DialogTitle>
              <p className="truncate text-xs text-muted-foreground">
                {modal.needsVerification
                  ? t('bots.console.status.needsVerification', 'Needs verification')
                  : modal.taskTitle
                    ? t('bots.console.status.workingOn', 'Working on: {{title}}', {
                        title: modal.taskTitle
                      })
                    : t('bots.console.standalone.subtitle', 'Live execution process')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t('common.close', 'Close')}
            onClick={closeStandaloneBotModal}
          >
            <X className="size-4" />
          </Button>
        </DialogHeader>

        {modal.needsVerification ? (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden />
            <span>
              {t(
                'bots.console.standalone.verificationNotice',
                'This assistant paused to wait for your login or security verification. Open its conversation to help verify and continue.'
              )}
            </span>
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">
            {t('bots.console.activeWork.heading', 'Currently working on')}
          </div>
          {tasks.length > 0 ? (
            <div className="space-y-2">
              {tasks.map((task) => (
                <div
                  key={task.id}
                  className="rounded-lg border border-border bg-muted/30 p-3 text-xs"
                >
                  <div className="font-medium text-foreground">
                    {task.title ??
                      t('bots.console.activeWork.untitledTask', 'Handling delegated task')}
                  </div>
                  {task.progressText ? (
                    <div className="mt-1 text-muted-foreground">{task.progressText}</div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-border/60 bg-muted/20 p-3 text-xs text-muted-foreground">
              {t(
                'bots.console.standalone.noActiveTasks',
                'No active delegated tasks right now. Closing this view will not interrupt background work.'
              )}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={closeStandaloneBotModal}>
            {t('bots.console.standalone.keepPrimaryChat', 'Stay in main chat')}
          </Button>
          <Button type="button" size="sm" onClick={openFullConversation}>
            <ExternalLink className="mr-1.5 size-3.5" aria-hidden />
            {modal.needsVerification
              ? t('bots.console.activeWork.openVerify', 'Open window to help verify')
              : t('bots.console.standalone.openConversation', 'Open full conversation')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
