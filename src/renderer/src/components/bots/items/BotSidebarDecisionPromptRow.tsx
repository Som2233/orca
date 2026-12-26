import { memo } from 'react'
import { ArrowRight, CircleHelp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemActivityAt,
  formatBotItemNumber,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import { isBotItemUnseen } from '../../../../../shared/bots/bot-item-groups'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotItemCommentBox } from './BotItemCommentBox'
import { BotItemNavRow } from './BotItemStepper'
import { jumpToBotDecisionCard } from './decision-card-chat-target'

/** Compact pure-prompt row for `needs_you` items in sidebar panels: no inline options or inputs;
 *  a single click jumps straight to the inline decision card in chat. */
export const BotSidebarDecisionPromptRow = memo(function BotSidebarDecisionPromptRow({
  bot,
  item,
  now,
  face = null,
  unseen = false,
  tabbable = true,
  listItem = true,
  enterTarget = false
}: {
  bot: Bot
  item: BotItem
  now?: number
  /** Shown in group panels where items come from multiple bots. */
  face?: Bot | null
  unseen?: boolean
  tabbable?: boolean
  listItem?: boolean
  /** First search match: quietly highlighted while the search field has focus. */
  enterTarget?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const clock = useNow(60_000, now === undefined)
  const effectiveNow = now ?? clock
  const questionSummary =
    item.question?.gist ||
    (item.question?.text ? botItemQuestionLine(item.question.text) : '') ||
    t('bots.items.status.needsYou', 'Needs you')
  const jumpHint = t('bots.items.decision.sidebarJumpHint', 'Jump to chat')
  const titleLine = `${formatBotItemNumber(item.number)} · ${item.title}`

  return (
    <div
      role={listItem ? 'listitem' : undefined}
      data-bot-item={item.number}
      data-bot-decision-prompt-row={item.uid}
      className="px-1 py-0.5"
    >
      <button
        type="button"
        data-bot-item-open=""
        tabIndex={tabbable ? undefined : -1}
        aria-label={`${titleLine} — ${questionSummary} — ${jumpHint}`}
        onClick={() => void jumpToBotDecisionCard(bot, item)}
        className={cn(
          'group/decision-prompt flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-lg border border-agent-question/25 bg-card/80 px-2.5 py-2 text-left transition-colors hover:border-agent-question/45 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          enterTarget &&
            '[[data-bot-items-scroller]:has([data-bot-items-search-input]:focus)_&]:bg-accent'
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {face ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
              <BotAvatar bot={face} className="size-3.5 rounded-full" />
              <span className="max-w-20 truncate">{face.name}</span>
            </span>
          ) : (
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
          )}
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {titleLine}
          </span>
          {unseen ? (
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-foreground" />
          ) : null}
          <span className="shrink-0 whitespace-nowrap text-2xs tabular-nums text-muted-foreground">
            {formatUiShortTimeAgo(botItemActivityAt(item, effectiveNow), intlLocale, effectiveNow)}
          </span>
        </div>
        <div className="flex min-w-0 items-start gap-1.5">
          <CircleHelp className="mt-0.5 size-3 shrink-0 text-agent-question" aria-hidden />
          <span className="line-clamp-2 min-w-0 flex-1 text-xs text-muted-foreground break-words">
            {questionSummary}
          </span>
          <span className="inline-flex shrink-0 items-center gap-0.5 self-end text-2xs font-medium text-agent-question-text">
            {jumpHint}
            <ArrowRight className="size-3" aria-hidden />
          </span>
        </div>
      </button>
    </div>
  )
})

/** Read-only redirect banner shown in `BotItemView` when an item is in `needs_you`, keeping all
 *  decision interaction exclusively in the conversation's inline decision card. */
export function BotItemDecisionRedirectBanner({
  bot,
  item,
  nav
}: {
  bot: Bot
  item: BotItem
  nav?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const questionSummary =
    item.question?.gist ||
    (item.question?.text ? botItemQuestionLine(item.question.text) : '') ||
    null

  return (
    <div
      data-bot-item-decision-redirect=""
      className="shrink-0 border-t border-border bg-muted/50 px-4 py-3"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start gap-2">
          <CircleHelp className="mt-0.5 size-4 shrink-0 text-agent-question" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {questionSummary ? (
              <p className="line-clamp-2 text-xs font-medium text-foreground break-words">
                {questionSummary}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {t(
                'bots.items.decision.viewInChatBanner',
                'Decisions are handled inline in the conversation so you can read the full context.'
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <Button type="button" size="sm" onClick={() => void jumpToBotDecisionCard(bot, item)}>
            <span>{t('bots.items.decision.jumpToChatAction', 'Jump to chat to decide')}</span>
            <ArrowRight className="size-3.5" aria-hidden />
          </Button>
          {nav ? <div className="shrink-0">{nav}</div> : null}
        </div>
      </div>
    </div>
  )
}

export { BotItemNavRow }

/** Renders a `needs_you` row in `BotItemsList` for both `BotNeedsYouSection` and search windowing. */
export function renderBotDecisionPromptRow(
  owner: {
    botOf: (item: BotItem) => Bot
    faces: boolean
    seenOf: (item: BotItem) => string
  },
  item: BotItem,
  now: number,
  enterTargetUid: string | null,
  tabbable?: boolean
): React.JSX.Element {
  return (
    <BotSidebarDecisionPromptRow
      key={item.uid}
      bot={owner.botOf(item)}
      item={item}
      now={now}
      face={owner.faces ? owner.botOf(item) : null}
      unseen={isBotItemUnseen(item, owner.seenOf(item))}
      tabbable={tabbable}
      listItem={tabbable === undefined}
      enterTarget={enterTargetUid === item.uid}
    />
  )
}

/** Renders the read-only decision redirect banner for `needs_you` items, nav for deleted items, or the comment box. */
export function BotItemDecisionOrFooter({
  deleted,
  ownerBot,
  ...commentBox
}: {
  deleted: boolean
  ownerBot: Bot
} & React.ComponentProps<typeof BotItemCommentBox>): React.JSX.Element | null {
  if (deleted) {
    return commentBox.nav ? <BotItemNavRow nav={commentBox.nav} /> : null
  }
  if (commentBox.item.status === 'needs_you') {
    return (
      <BotItemDecisionRedirectBanner bot={ownerBot} item={commentBox.item} nav={commentBox.nav} />
    )
  }
  return <BotItemCommentBox {...commentBox} />
}
