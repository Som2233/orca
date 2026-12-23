import { createContext, useContext } from 'react'
import type { BotDecisionCardTarget } from '@/lib/agent-session/open/bot-link-item-target'

export type NativeChatDecisionCardHostContextValue = {
  sessionId: string | null
  jumpToDecisionCard: (card: BotDecisionCardTarget) => void
}

export const NativeChatDecisionCardHostContext =
  createContext<NativeChatDecisionCardHostContextValue | null>(null)

export function useNativeChatDecisionCardHost(): NativeChatDecisionCardHostContextValue | null {
  return useContext(NativeChatDecisionCardHostContext)
}
