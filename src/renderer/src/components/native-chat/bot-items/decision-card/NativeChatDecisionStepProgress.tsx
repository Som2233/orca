import { useTranslate } from '@/i18n/use-translate'
import {
  botItemQuestionLine,
  type BotItemDecision
} from '../../../../../../shared/bots/bot-item-ask'
import { stepAnswerPreview, type DecisionCardDraft } from './use-decision-card-draft'

export function NativeChatDecisionStepProgress({
  decisions,
  draft,
  activeStep,
  onSelectStep
}: {
  decisions: readonly BotItemDecision[]
  draft: DecisionCardDraft
  activeStep: number
  onSelectStep: (stepIndex: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const totalSteps = decisions.length

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-chat-foreground">
          {t(
            'components.native-chat.decisionCard.stepProgress',
            'Question {{current}} of {{total}}',
            {
              current: activeStep + 1,
              total: totalSteps
            }
          )}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {decisions.map((decision, index) => {
          if (index === activeStep) {
            return null
          }
          const preview = stepAnswerPreview(decision, draft, index)
          const isSkipped = draft.skipped.includes(index)
          if (!preview && !isSkipped) {
            return null
          }
          return (
            <div
              key={decision.question}
              className="flex items-center gap-2 rounded-lg border border-border bg-muted/50 px-2.5 py-1.5 text-xs"
            >
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                <span className="font-medium text-chat-foreground">
                  {botItemQuestionLine(decision.question)}
                </span>
                {preview
                  ? ` · ${preview}`
                  : ` · ${t('components.native-chat.question.skip', 'Skip')}`}
              </span>
              <button
                type="button"
                disabled={draft.submitting}
                onClick={() => onSelectStep(index)}
                className="shrink-0 rounded-sm text-xs font-medium text-chat-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('bots.items.ask.change', 'Change')}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
