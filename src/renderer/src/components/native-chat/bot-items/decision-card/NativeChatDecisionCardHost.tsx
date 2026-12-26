import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { useBotForChat } from '@/components/bots/bot-workspace'
import type { BotDecisionCardTarget } from '@/lib/agent-session/open/bot-link-item-target'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatVisualOwner } from '../../media/visuals/native-chat-visual-owner'
import { NativeChatDecisionCardHostContext } from './native-chat-decision-card-context'
import { NativeChatDecisionStickyDock } from './NativeChatDecisionStickyDock'
import { NativeChatUnanchoredDecisionCards } from './NativeChatUnanchoredDecisionCards'

export type NativeChatDecisionHostBase = {
  sessionId: string | null
  scrollRef: React.RefObject<HTMLDivElement | null>
  jumpToDecisionCard: (card: BotDecisionCardTarget) => void
  slots?: readonly NativeChatTranscriptSlot[]
  enabled?: boolean
}

export type NativeChatDecisionCardSlotsConfig = NativeChatDecisionHostBase & {
  enabled: boolean
  slots: readonly NativeChatTranscriptSlot[]
  hasMoreHistory: boolean
  virtualItems: readonly VirtualItem[]
  inline?: boolean
}

const NO_SLOTS: readonly NativeChatTranscriptSlot[] = []
const SlotsConfigContext = createContext<NativeChatDecisionCardSlotsConfig | null>(null)

export function Provider({
  host,
  slots: slotsProp,
  hasMore,
  virtualItems,
  inline,
  enabled: enabledProp,
  children
}: {
  host: NativeChatDecisionHostBase
  slots?: readonly NativeChatTranscriptSlot[]
  hasMore: boolean
  virtualItems: readonly VirtualItem[]
  inline?: boolean
  enabled?: boolean
  children: ReactNode
}): React.JSX.Element {
  const { sessionId, scrollRef, jumpToDecisionCard } = host
  const slots = slotsProp ?? host.slots ?? NO_SLOTS
  const enabled = enabledProp ?? host.enabled ?? true
  const bot = useBotForChat(useNativeChatVisualOwner())
  const hostValue = useMemo(
    () => ({ sessionId, jumpToDecisionCard }),
    [jumpToDecisionCard, sessionId]
  )
  const config = useMemo<NativeChatDecisionCardSlotsConfig>(
    () => ({
      enabled,
      sessionId,
      slots,
      scrollRef,
      jumpToDecisionCard,
      hasMoreHistory: hasMore,
      virtualItems,
      inline
    }),
    [enabled, sessionId, slots, scrollRef, jumpToDecisionCard, hasMore, virtualItems, inline]
  )
  return (
    <NativeChatDecisionCardHostContext.Provider value={hostValue}>
      <SlotsConfigContext.Provider value={config}>
        {children}
        {enabled ? (
          <NativeChatDecisionStickyDock
            bot={bot}
            sessionId={sessionId}
            slots={slots}
            virtualItems={virtualItems}
            scrollRef={scrollRef}
            onJumpToDecisionCard={jumpToDecisionCard}
            inline={inline}
          />
        ) : null}
      </SlotsConfigContext.Provider>
    </NativeChatDecisionCardHostContext.Provider>
  )
}

export function Tail(): React.JSX.Element | null {
  const config = useContext(SlotsConfigContext)
  const bot = useBotForChat(useNativeChatVisualOwner())
  return config?.enabled ? (
    <NativeChatUnanchoredDecisionCards
      bot={bot}
      sessionId={config.sessionId}
      slots={config.slots}
      hasMoreHistory={config.hasMoreHistory}
    />
  ) : null
}
