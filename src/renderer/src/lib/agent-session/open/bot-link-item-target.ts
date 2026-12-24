import { create } from 'zustand'

export type BotLinkItemTarget = { sessionId: string; itemId: string }
export type BotDecisionCardTarget = { itemUid: string; questionId?: string | null }
export type DecisionCardPulseTarget = {
  sessionId: string
  itemUid: string
  questionId?: string | null
  nonce: number
}

/** Without an item or decisionCard: the chat's newest output. */
export type BotLinkTarget = {
  sessionId: string
  itemId?: string
  decisionCard?: BotDecisionCardTarget
}

export const DECISION_CARD_PULSE_DURATION_MS = 1400

let pulseNonce = 0
let pulseTimer: ReturnType<typeof setTimeout> | null = null

/** Scroll once; the selected pending prompt stays selected until it resolves. */
export const useBotLinkItemTarget = create<{
  target: BotLinkTarget | null
  prompt: BotLinkItemTarget | null
  pulse: DecisionCardPulseTarget | null
}>()(() => ({ target: null, prompt: null, pulse: null }))

export function targetBotLinkItem(sessionId: string, itemId?: string): void {
  const target = itemId ? { sessionId, itemId } : null
  useBotLinkItemTarget.setState({ target, prompt: target })
}

/** Target an inline decision card in `sessionId` for cross-session scroll & highlight pulse. */
export function targetBotDecisionCard(
  sessionId: string,
  decisionCard: BotDecisionCardTarget
): void {
  useBotLinkItemTarget.setState({ target: { sessionId, decisionCard } })
}

/** Play a single 1400ms highlight pulse on the landed inline decision card. */
export function triggerDecisionCardPulse(
  sessionId: string,
  decisionCard: BotDecisionCardTarget
): void {
  if (pulseTimer !== null) {
    clearTimeout(pulseTimer)
    pulseTimer = null
  }
  const nonce = ++pulseNonce
  useBotLinkItemTarget.setState({
    pulse: {
      sessionId,
      itemUid: decisionCard.itemUid,
      questionId: decisionCard.questionId ?? null,
      nonce
    }
  })
  pulseTimer = setTimeout(() => {
    pulseTimer = null
    if (useBotLinkItemTarget.getState().pulse?.nonce === nonce) {
      useBotLinkItemTarget.setState({ pulse: null })
    }
  }, DECISION_CARD_PULSE_DURATION_MS)
}

export function useDecisionCardPulseTarget(
  sessionId: string | null
): DecisionCardPulseTarget | null {
  return useBotLinkItemTarget((state) =>
    sessionId && state.pulse?.sessionId === sessionId ? state.pulse : null
  )
}

export function isDecisionCardPulsing(
  pulse: DecisionCardPulseTarget | null,
  itemUid: string,
  questionId?: string | null
): boolean {
  if (!pulse || pulse.itemUid !== itemUid) {
    return false
  }
  if (!pulse.questionId || !questionId) {
    return true
  }
  return pulse.questionId === questionId
}

/** Back to the chat's newest output, keeping any selected prompt. */
export function targetBotChatLatest(sessionId: string): void {
  useBotLinkItemTarget.setState({ target: { sessionId } })
}

export function consumeBotLinkItem(target: BotLinkTarget): void {
  if (useBotLinkItemTarget.getState().target === target) {
    useBotLinkItemTarget.setState({ target: null })
  }
}

export function useBotLinkPrompt<T extends { itemId: string }>(
  sessionId: string,
  prompts: readonly T[]
): T | null {
  const target = useBotLinkItemTarget((state) => state.prompt)
  return (
    (target?.sessionId === sessionId
      ? prompts.find((item) => item.itemId === target.itemId)
      : null) ??
    prompts[0] ??
    null
  )
}
