import { botItemPicksText, type BotItemDecision } from '../../../../../../shared/bots/bot-item-ask'
import {
  botItemAnswersText,
  botItemRideAlongText
} from '../../../../../../shared/bots/bot-item-answer-lines'
import type { DecisionCardDraft } from './use-decision-card-draft'

export type DecisionSubmissionPayload = {
  text: string
  skipped: number[]
  canSubmit: boolean
  /** True when every question step has either an answer or an explicit Skip. */
  allStepsResolved: boolean
}

export function stepAnswerPreview(
  decision: BotItemDecision,
  draft: DecisionCardDraft,
  stepIndex: number
): string | null {
  const selected = new Set(draft.selections[stepIndex] ?? [])
  const custom = (draft.customTexts[stepIndex] ?? '').trim()
  if (decision.multi) {
    const joined = botItemPicksText(decision.replies, selected, custom)
    return joined || null
  }
  const pick = [...selected][0] ?? ''
  if (pick && custom) {
    return `${pick} — ${custom}`
  }
  return pick || custom || null
}

/** Builds the owner comment payload from the current decision card draft. */
export function buildDecisionSubmissionPayload(
  decisions: readonly BotItemDecision[],
  draft: DecisionCardDraft
): DecisionSubmissionPayload {
  if (decisions.length === 0) {
    const text = (draft.customTexts[0] ?? '').trim()
    const canSubmit = text.length > 0
    return { text, skipped: [], canSubmit, allStepsResolved: canSubmit }
  }
  const shape = { body: '', decisions: [...decisions] }
  if (decisions.length === 1) {
    const decision = decisions[0]!
    const selected = new Set(draft.selections[0] ?? [])
    const custom = (draft.customTexts[0] ?? '').trim()
    const pick = [...selected][0] ?? ''
    const text = decision.multi
      ? botItemPicksText(decision.replies, selected, custom)
      : pick && custom
        ? botItemRideAlongText(shape, [pick], custom)
        : pick || custom
    const canSubmit = text.trim().length > 0
    return { text, skipped: [], canSubmit, allStepsResolved: canSubmit }
  }
  const answers: (string | null)[] = decisions.map((decision, index) => {
    if (draft.skipped.includes(index)) {
      return null
    }
    return stepAnswerPreview(decision, draft, index)
  })
  const answeredCount = answers.filter(Boolean).length
  const allStepsResolved = decisions.every(
    (_, index) => Boolean(answers[index]) || draft.skipped.includes(index)
  )
  const skipped = decisions.flatMap((_, index) => (answers[index] ? [] : [index]))
  const text = answeredCount > 0 ? botItemAnswersText(shape, answers) : ''
  return {
    text,
    skipped,
    canSubmit: answeredCount > 0 && text.trim().length > 0,
    allStepsResolved
  }
}
