import { useEffect, useMemo, useState } from 'react'
import { useBotNeedsYouItems } from '@/components/activity/inbox/use-bot-needs-you-items'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem } from '../../../../../../shared/bots/bot-items'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  collectAnchoredDecisions,
  filterUnanchoredNeedsYouItems,
  isDecisionItemAnchored
} from './decision-card-state'
import { filterVisibleSessionSecurityApprovals, isPrimaryBotHomeChat } from './decision-card-slots'
import { NativeChatDecisionCard } from './NativeChatDecisionCard'
import { NativeChatOutboxCards } from './NativeChatOutboxCards'
import { NativeChatSecurityApprovalCards } from './NativeChatSecurityApprovalCards'
import { useSessionSecurityApprovals } from './security-approval-client'
import { useHarnessInboxSnapshot } from '@/components/activity/inbox/harness-inbox-client'
import { usePrimaryConsoleSnapshot } from '@/components/bots/primary-console-client'
import { NativeChatOrganizedDivider } from '../../messages/notices/NativeChatOrganizedDivider'

/** Fallback slot at the end of a bot chat for active `needs_you` items without a Journal anchor
 *  (e.g. legacy pre-upgrade asks, cleared transcripts, or closed source sub-chats). Keeps recently
 *  decided fallback cards in place as archived records for the current session visit. */
export function NativeChatUnanchoredDecisionCards({
  bot,
  sessionId,
  slots,
  hasMoreHistory
}: {
  bot: Bot | null
  sessionId: string | null
  slots: readonly NativeChatTranscriptSlot[]
  hasMoreHistory: boolean
}): React.JSX.Element | null {
  const needsYou = useBotNeedsYouItems(bot)
  const primaryBotId = useAppStoreKey('primaryBotId')
  const isPrimaryHome = isPrimaryBotHomeChat(bot, sessionId, primaryBotId)
  const consoleSnapshot = usePrimaryConsoleSnapshot(
    isPrimaryHome && sessionId ? sessionId : undefined
  )
  const lastRotationSummary = isPrimaryHome
    ? (consoleSnapshot.context?.lastRotationSummary ?? null)
    : null
  // Chatless system proposals live strictly in Inbox and NEVER insert cards into conversations.
  const { approvals: sessionSecurityApprovals, refresh: refreshSecurityApprovals } =
    useSessionSecurityApprovals(sessionId, { includeChatless: false })
  const pendingSecurityApprovals = useMemo(
    () => filterVisibleSessionSecurityApprovals(sessionSecurityApprovals, sessionId, false),
    [sessionId, sessionSecurityApprovals]
  )
  const inboxSnapshot = useHarnessInboxSnapshot()
  const sessionOutboxItems = useMemo(
    () =>
      sessionId
        ? inboxSnapshot.outboxItems.filter((item) => item.proposerSessionId === sessionId)
        : [],
    [inboxSnapshot.outboxItems, sessionId]
  )
  const [recentlyResolved, setRecentlyResolved] = useState<ReadonlyMap<string, BotItem>>(
    () => new Map()
  )

  useEffect(() => {
    setRecentlyResolved(new Map())
  }, [sessionId])

  const anchors = useMemo(() => collectAnchoredDecisions(slots), [slots])

  const activeUnanchored = useMemo(() => {
    if (!bot || !sessionId || !needsYou.read) {
      return []
    }
    return filterUnanchoredNeedsYouItems({
      items: needsYou.read.items,
      bot,
      sessionId,
      anchors,
      hasMoreHistory
    })
  }, [anchors, bot, hasMoreHistory, needsYou.read, sessionId])

  const displayedItems = useMemo(() => {
    const byUid = new Map<string, BotItem>()
    for (const item of activeUnanchored) {
      byUid.set(item.uid, item)
    }
    for (const [uid, item] of recentlyResolved) {
      if (!isDecisionItemAnchored(anchors, item) && !byUid.has(uid)) {
        byUid.set(uid, item)
      }
    }
    return [...byUid.values()].sort((a, b) => a.lastActivityAt - b.lastActivityAt)
  }, [activeUnanchored, anchors, recentlyResolved])

  const hasCompactionDivider = useMemo(
    () =>
      slots.some(
        (slot) =>
          slot.kind === 'message' &&
          slot.message.role === 'system' &&
          slot.message.blocks.some(
            (block) =>
              block.type === 'text' &&
              (block.presentation === 'compaction' || block.text.includes('compacted'))
          )
      ),
    [slots]
  )
  const showPostClearOrganizedDivider = Boolean(lastRotationSummary) && !hasCompactionDivider

  if (
    !sessionId ||
    (displayedItems.length === 0 &&
      pendingSecurityApprovals.length === 0 &&
      sessionOutboxItems.length === 0 &&
      !showPostClearOrganizedDivider)
  ) {
    return null
  }

  return (
    <div data-decision-card-unanchored-list="" className="mt-3 flex flex-col gap-2">
      {showPostClearOrganizedDivider ? (
        <NativeChatOrganizedDivider summary={lastRotationSummary} />
      ) : null}
      {pendingSecurityApprovals.length > 0 ? (
        <NativeChatSecurityApprovalCards
          approvals={pendingSecurityApprovals}
          onDecided={refreshSecurityApprovals}
        />
      ) : null}
      {sessionOutboxItems.length > 0 ? <NativeChatOutboxCards items={sessionOutboxItems} /> : null}
      {bot
        ? displayedItems.map((item) => {
            const questionId = item.waitingAsk ?? item.question?.eventId
            return (
              <div key={item.uid} data-decision-card-unanchored-uid={item.uid}>
                <NativeChatDecisionCard
                  asked={{
                    uid: item.uid,
                    ...(questionId ? { questionId } : {}),
                    question: item.question?.text || item.title
                  }}
                  bot={bot}
                  itemBot={bot}
                  fallbackItem={item}
                  onSubmitted={() => {
                    setRecentlyResolved((prev) => {
                      const next = new Map(prev)
                      next.set(item.uid, item)
                      return next
                    })
                  }}
                />
              </div>
            )
          })
        : null}
    </div>
  )
}
