// Single-line collapsible drawer at the bottom of the Bots sidebar folding Primary Bot's background
// scheduled / event ephemeral runs so quiet NO_REPLY runs never spam the main list (Module 1).
import { useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp, Clock, CheckCircle2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/bot-chat-tree'
import { openBotSession } from './bot-session-open'
import { useBotOwnChatTree } from './use-bot-chat-tree'

/** Identifies ephemeral scheduled/event background runs belonging to the Primary Bot. */
export function isBackgroundAutomationChat(
  chat: Pick<BotChatTreeChat, 'origin' | 'title'>
): boolean {
  if (chat.origin === 'automation') {
    return true
  }
  const title = chat.title.trim()
  return /^run\s+\d+\b/i.test(title)
}

function isRunAbnormal(chat: BotChatTreeChat): boolean {
  if (chat.unread) {
    return true
  }
  return chat.running.some((worker) => worker.state === 'needs-you')
}

export function PrimaryBackgroundRunsDrawer({
  primaryBot
}: {
  primaryBot: Bot
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const tree = useBotOwnChatTree(primaryBot)
  if (tree.state !== 'ready') {
    return null
  }
  const backgroundRuns = tree.chats.filter(
    (chat) => !chat.closed && isBackgroundAutomationChat(chat)
  )
  if (backgroundRuns.length === 0) {
    return null
  }
  const abnormalRuns = backgroundRuns.filter(isRunAbnormal)
  const normalCount = backgroundRuns.length - abnormalRuns.length
  const hasAlert = abnormalRuns.length > 0

  return (
    <div
      data-primary-background-runs-drawer=""
      className="mt-1.5 shrink-0 border-t border-worktree-sidebar-border/70 pt-1.5"
    >
      <button
        type="button"
        data-primary-background-runs-toggle=""
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          'flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
          hasAlert
            ? 'bg-amber-500/12 font-medium text-amber-700 hover:bg-amber-500/18 dark:text-amber-300'
            : 'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground'
        )}
      >
        {hasAlert ? (
          <AlertTriangle className="size-3.5 shrink-0 text-amber-500" aria-hidden />
        ) : (
          <Clock className="size-3.5 shrink-0 opacity-75" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate">
          {hasAlert
            ? t(
                'bots.console.backgroundRuns.alertSummary',
                'Background scheduled tasks · {{alerts}} need attention · {{normal}} normal',
                { alerts: abnormalRuns.length, normal: normalCount }
              )
            : t(
                'bots.console.backgroundRuns.normalSummary',
                'Background scheduled tasks · {{count}} normal',
                { count: backgroundRuns.length }
              )}
        </span>
        {open ? (
          <ChevronUp className="size-3.5 shrink-0 opacity-70" aria-hidden />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
        )}
      </button>

      {open ? (
        <div className="mt-1 flex flex-col gap-0.5 pl-1">
          {backgroundRuns.map((chat) => {
            const alert = isRunAbnormal(chat)
            return (
              <button
                key={chat.chatId}
                type="button"
                data-primary-background-run={chat.chatId}
                onClick={() => openBotSession(primaryBot, chat.chatId)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring',
                  alert ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'
                )}
              >
                {alert ? (
                  <AlertTriangle className="size-3 shrink-0 text-amber-500" aria-hidden />
                ) : (
                  <CheckCircle2 className="size-3 shrink-0 text-emerald-500/80" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
