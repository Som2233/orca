// The row Orca leaves in the chat that asked or handed work to a bot: who it went
// to, which kind, and its answer or why it wasn't sent, read from Orca's record as that bot's chat changes.
import { ArrowUpRight, Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { callBotRpc } from '@/lib/bot-hosts'
import { useEffect, useState } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { openBotSession } from '../bots/bot-session-open'
import { openBotStandaloneWindow } from '../bots/open-bot-standalone-window'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import {
  botRequestCardRereads,
  type BotRequestCard,
  type BotRequestCardReading
} from '../../../../shared/bots/bot-request-card'
import { foldBotRequestMail } from './bot-request-folded-mail'
import {
  BOT_REQUEST_CARD_COPY,
  botRequestCardView,
  formatInlineBotRequestReason,
  type BotRequestCardSay
} from '../../../../shared/bots/bot-request-card-view'
import type { BotCardCopyValues } from '../../../../shared/native-chat/bot-cards/bot-card-copy'
import { NativeChatEventRow } from './messages/events/NativeChatEventRow'
import { NativeChatClientAskRequestCard } from './NativeChatClientAskRequestCard'
import { NativeChatDeliverableArtifactCard } from './media/artifacts/NativeChatDeliverableArtifactCard'
import { useNativeChatVisualOwner } from './media/visuals/native-chat-visual-owner'
import {
  NATIVE_CHAT_INLINE_NAME,
  NATIVE_CHAT_ROW_SHARE
} from './messages/events/native-chat-inline-chip'
import {
  NativeChatRequestSubject,
  REQUEST_ICON,
  sentRequestCopy
} from './messages/events/NativeChatSentSessionRequest'

const COPY = BOT_REQUEST_CARD_COPY
const PIECES: Record<keyof typeof COPY, (values?: BotCardCopyValues) => string> = {
  notSentTo: () => translate('components.native-chat.botRequest.notSentTo', COPY.notSentTo),
  ...sentRequestCopy,
  paused: (values) => translate('components.native-chat.botRequest.paused', COPY.paused, values),
  botsOff: () => translate('components.native-chat.botRequest.botsOff', COPY.botsOff),
  depthCapExceeded: () =>
    translate('components.native-chat.botRequest.depthCapExceeded', COPY.depthCapExceeded),
  primaryDelegationPolicy: () =>
    translate(
      'components.native-chat.botRequest.primaryDelegationPolicy',
      COPY.primaryDelegationPolicy
    ),
  chatNotOwnedByDelegator: () =>
    translate(
      'components.native-chat.botRequest.chatNotOwnedByDelegator',
      COPY.chatNotOwnedByDelegator
    ),
  invalidDelegationType: () =>
    translate(
      'components.native-chat.botRequest.invalidDelegationType',
      COPY.invalidDelegationType
    ),
  chatNotFound: (values) =>
    translate('components.native-chat.botRequest.chatNotFound', COPY.chatNotFound, values),
  botNotFound: (values) =>
    translate('components.native-chat.botRequest.botNotFound', COPY.botNotFound, values),
  invalidRequestType: (values) =>
    translate(
      'components.native-chat.botRequest.invalidRequestType',
      COPY.invalidRequestType,
      values
    ),
  workerNotAllowed: () =>
    translate('components.native-chat.botRequest.workerNotAllowed', COPY.workerNotAllowed),
  sameChat: () => translate('components.native-chat.botRequest.sameChat', COPY.sameChat),
  surfaceLockConflict: (values) =>
    translate(
      'components.native-chat.botRequest.surfaceLockConflict',
      COPY.surfaceLockConflict,
      values
    ),
  mandateExceeded: () =>
    translate('components.native-chat.botRequest.mandateExceeded', COPY.mandateExceeded),
  maxReassignmentsReached: () =>
    translate(
      'components.native-chat.botRequest.maxReassignmentsReached',
      COPY.maxReassignmentsReached
    ),
  multipleExclusiveResources: () =>
    translate(
      'components.native-chat.botRequest.multipleExclusiveResources',
      COPY.multipleExclusiveResources
    ),
  couldNotTake: (values) =>
    translate('components.native-chat.botRequest.couldNotTake', COPY.couldNotTake, values)
}
const say: BotRequestCardSay = (id, values) => PIECES[id](values)
const EMPTY_READING: BotRequestCardReading = { outcome: null, answer: null, mailIds: [] }

/** Nothing to read for a request Orca refused to send. */
function useOutcome(
  bot: Bot,
  messageId: string | undefined,
  status: string,
  sentAt: number | null
): BotRequestCardReading {
  const [reading, setReading] = useState<BotRequestCardReading>({
    outcome: null,
    answer: null,
    mailIds: []
  })
  const { hostId } = bot
  // An answer or a dropped request lands as that bot's chat changes, so each change rereads it.
  const settled = reading.outcome !== null
  useEffect(() => {
    if (!messageId || !botRequestCardRereads(settled, sentAt, Date.now())) {
      return
    }
    let live = true
    void callBotRpc<BotRequestCardReading>({ hostId }, 'bots.request.outcome', {
      messageId
    })
      .then((result) => {
        foldBotRequestMail(result.mailIds ?? [])
        if (live) {
          setReading(result)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [hostId, messageId, settled, sentAt, status, bot.paused, bot.chatSessionId])
  return reading
}

export function NativeChatBotRequestCard({
  card,
  cardId,
  timestamp,
  fallback
}: {
  card: BotRequestCard
  /** The transcript item carrying the card, so its fold outlives the row. */
  cardId: string
  timestamp: number | null
  /** The host's line, for a bot this window doesn't list. */
  fallback: string
}): React.JSX.Element {
  useUiLanguageRevision()
  const bot = useBots().find((entry) => entry.id === card.toBotId)
  // Asked of an agent on a computer paired to this chat's host: read from that host, not a bot's.
  if (card.client) {
    return (
      <NativeChatClientAskRequestCard
        card={card}
        client={card.client}
        cardId={cardId}
        timestamp={timestamp}
      />
    )
  }
  if (!bot) {
    if (!card.messageId) {
      const view = botRequestCardView(card, EMPTY_READING, '', say)
      const refusalInline = formatInlineBotRequestReason(view.line)
      return (
        <NativeChatEventRow
          icon={REQUEST_ICON}
          badge="failed"
          label={[`${view.heading} ${card.toBotName}`, refusalInline].filter(Boolean).join(' · ')}
          timestamp={timestamp}
          disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
          details={
            <>
              <p>{view.line}</p>
              {card.subject ? <p className="text-chat-foreground-faint">{card.subject}</p> : null}
            </>
          }
        >
          <span className="shrink-0">{view.heading}</span>
          <span className={NATIVE_CHAT_INLINE_NAME} title={card.toBotName}>
            {card.toBotName}
          </span>
          {refusalInline ? (
            <span
              data-bot-request-refusal-reason
              className={cn(NATIVE_CHAT_ROW_SHARE, 'text-chat-foreground-faint')}
              title={view.line}
            >
              · {refusalInline}
            </span>
          ) : null}
        </NativeChatEventRow>
      )
    }
    return (
      <NativeChatEventRow icon={REQUEST_ICON} badge={null} timestamp={timestamp}>
        {fallback}
      </NativeChatEventRow>
    )
  }
  return <KnownBotRequestCard bot={bot} card={card} cardId={cardId} timestamp={timestamp} />
}

function KnownBotRequestCard({
  bot,
  card,
  cardId,
  timestamp
}: {
  bot: Bot
  card: BotRequestCard
  cardId: string
  timestamp: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const status = useWorktreeActivityStatus(folderWorkspaceKey(bot.folderWorkspaceId))
  const reading = useOutcome(bot, card.messageId, status, timestamp)
  const owner = useNativeChatVisualOwner()
  // The chat the request went to, unless that is Home now; Home until it's known.
  const { chatId } = reading
  const openChat = () =>
    chatId && chatId !== bot.chatSessionId ? openBotSession(bot, chatId) : void openBotHomeTab(bot)
  const openStandalone = (event: React.MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    void openBotStandaloneWindow({
      bot,
      chatId: chatId ?? null,
      taskTitle: card.subject || null,
      needsVerification: reading.needsVerification === true
    })
  }
  const view = botRequestCardView(card, reading, status, say)
  const subject = view.sent ? card.subject : ''
  const refusalInline = view.sent ? '' : formatInlineBotRequestReason(view.line)
  const bubbledArtifacts = reading.artifacts ?? []
  const verificationBadgeLabel =
    reading.verificationStatus === 'verified'
      ? t('bots.console.requestCard.reviewed', 'Reviewed')
      : reading.verificationStatus === 'step1_passed'
        ? t('bots.console.requestCard.autoChecked', 'Auto-checked')
        : null
  return (
    <div>
      <NativeChatEventRow
        icon={REQUEST_ICON}
        badge={view.badge}
        label={[`${view.heading} ${bot.name}`, view.sent ? subject : refusalInline]
          .filter(Boolean)
          .join(' · ')}
        timestamp={timestamp}
        disclosureKey={cardId ? `bot-request:${cardId}` : undefined}
        details={
          view.sent ? (
            view.answer ? (
              <p className="whitespace-pre-wrap">{view.answer}</p>
            ) : null
          ) : (
            <>
              <p>{view.line}</p>
              {card.subject ? <p className="text-chat-foreground-faint">{card.subject}</p> : null}
            </>
          )
        }
      >
        <span className="shrink-0">{view.heading}</span>
        {view.sent ? (
          <button
            type="button"
            onClick={openChat}
            title={bot.name}
            className={cn(
              NATIVE_CHAT_INLINE_NAME,
              'rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            )}
          >
            {bot.name}
          </button>
        ) : (
          <span className={NATIVE_CHAT_INLINE_NAME} title={bot.name}>
            {bot.name}
          </span>
        )}
        {view.sent ? (
          <NativeChatRequestSubject subject={subject} />
        ) : refusalInline ? (
          <span
            data-bot-request-refusal-reason
            className={cn(NATIVE_CHAT_ROW_SHARE, 'text-chat-foreground-faint')}
            title={view.line}
          >
            · {refusalInline}
          </span>
        ) : null}
        {view.sent && verificationBadgeLabel ? (
          <span
            data-bot-request-verification-badge={reading.verificationStatus ?? undefined}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-2xs font-medium text-emerald-700 dark:text-emerald-300"
          >
            <Check className="size-2.5 shrink-0" aria-hidden />
            {verificationBadgeLabel}
          </span>
        ) : null}
        {view.sent && reading.payloadTruncated ? (
          <span
            data-bot-request-summarized-badge=""
            className="inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground"
          >
            {t('bots.console.requestCard.longContentSummarized', 'Long content summarized')}
          </span>
        ) : null}
        {view.sent && reading.needsVerification ? (
          <span
            data-bot-request-verification-needed-badge=""
            className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-2xs font-medium text-amber-700 dark:text-amber-300"
          >
            {t('bots.console.status.needsVerification', 'Needs verification')}
          </span>
        ) : null}
        {view.sent ? (
          <button
            type="button"
            data-bot-request-open-standalone=""
            onClick={openStandalone}
            className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowUpRight className="size-3 shrink-0" aria-hidden />
            {t('bots.console.requestCard.watchInWindow', 'Watch in new window')}
          </button>
        ) : null}
      </NativeChatEventRow>
      {owner && bubbledArtifacts.length > 0 ? (
        <div data-bot-request-artifacts className="ml-5 mt-1">
          {bubbledArtifacts.map((artifact) => (
            <NativeChatDeliverableArtifactCard
              key={artifact.file}
              owner={owner}
              file={artifact.file}
              title={artifact.title}
              summary={artifact.summary}
              source={artifact.sourceBotName ?? bot.name}
              compact
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
