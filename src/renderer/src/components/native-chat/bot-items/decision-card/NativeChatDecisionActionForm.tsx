import { useCallback, useEffect } from 'react'
import { Check, CircleAlert, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotRef } from '@/lib/bot-hosts'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { commentOnBotItem } from '@/components/bots/items/use-bot-items'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  botItemQuestionLine,
  type BotItemDecision
} from '../../../../../../shared/bots/bot-item-ask'
import { refreshLiveItem } from '../bot-item-live-cache'
import {
  resolveSecurityApprovalChoice,
  type SecurityApprovalSubmission
} from './security-approval-client'
import {
  buildDecisionSubmissionPayload,
  stepAnswerPreview,
  useDecisionCardDraft
} from './use-decision-card-draft'
import { NativeChatDecisionStepProgress } from './NativeChatDecisionStepProgress'

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

function isConflictError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = typeof error.code === 'string' ? error.code : ''
    if (code === 'item_changed' || code === 'question_closed') {
      return true
    }
  }
  const message = errorMessage(error)
  return /item_changed|question_closed/i.test(message)
}

export function NativeChatDecisionActionForm({
  bot,
  itemUid,
  questionId,
  decisions,
  draftKey,
  keyboardShortcutActive,
  cardFocused = false,
  onSubmitted,
  onSubmitSecurityApproval,
  securityApproveLabel
}: {
  bot: BotRef | null
  itemUid: string
  questionId: string | null
  decisions: readonly BotItemDecision[]
  draftKey: string
  /** True only while pointer hovers this card or focus lives inside it; prevents stealing composer digits. */
  keyboardShortcutActive: boolean
  /** True while keyboard focus lives inside this card/dialog; takes priority over another hovered card. */
  cardFocused?: boolean
  onSubmitted?: () => void
  /** Scheme A security-approval submit path calling `harness.approvals.decide` directly (never `commentOnBotItem`). */
  onSubmitSecurityApproval?: (submission: SecurityApprovalSubmission) => Promise<void>
  securityApproveLabel?: string
}): React.JSX.Element {
  const t = useTranslate()
  const {
    draft,
    toggleOption,
    setCustomText,
    toggleSkip,
    setActiveStep,
    setSubmitting,
    setError,
    setConflictNotice,
    clear
  } = useDecisionCardDraft(draftKey)

  const totalSteps = decisions.length
  const activeStep = totalSteps > 0 ? Math.min(draft.activeStep, totalSteps - 1) : 0
  const activeDecision = totalSteps > 0 ? decisions[activeStep]! : null
  const activeSelections = draft.selections[activeStep] ?? []
  const activeCustomText = draft.customTexts[activeStep] ?? ''
  const payload = buildDecisionSubmissionPayload(decisions, draft)

  // Scoped 1..N option shortcuts when hovered or focused inside this card/dialog only.
  useEffect(() => {
    if (!keyboardShortcutActive || draft.submitting || !activeDecision) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isImeOwnedKeyboardEvent(event)) {
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return
      }
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
        return
      }
      // If another active decision card holds keyboard focus, only that focused card handles 1..N.
      const focusedCard =
        document.activeElement instanceof HTMLElement
          ? document.activeElement.closest<HTMLElement>('[data-decision-card-status="active"]')
          : null
      if (focusedCard && !cardFocused) {
        return
      }
      if (!/^[1-9]$/.test(event.key)) {
        return
      }
      const optionIndex = Number(event.key) - 1
      const option = activeDecision.replies[optionIndex]
      if (!option) {
        return
      }
      event.preventDefault()
      toggleOption(activeStep, option.label, activeDecision.multi === true)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    activeDecision,
    activeStep,
    cardFocused,
    draft.submitting,
    keyboardShortcutActive,
    toggleOption
  ])

  const submit = useCallback(async () => {
    if ((!bot && !onSubmitSecurityApproval) || draft.submitting || !payload.canSubmit) {
      return
    }
    setSubmitting(true)
    try {
      if (onSubmitSecurityApproval) {
        const approveLabel = securityApproveLabel ?? decisions[0]?.replies[0]?.label ?? 'Approve'
        const decision = resolveSecurityApprovalChoice(draft.selections[0]?.[0], approveLabel)
        await onSubmitSecurityApproval({
          decision,
          note: draft.customTexts[0]?.trim() || undefined
        })
      } else if (bot) {
        const requestId = createNonSecureContextUuid()
        await commentOnBotItem(
          bot,
          itemUid,
          payload.text,
          [],
          requestId,
          questionId ?? undefined,
          false,
          [],
          payload.skipped
        )
        refreshLiveItem(bot, itemUid)
      }
      clear()
      onSubmitted?.()
    } catch (error) {
      setSubmitting(false)
      if (!onSubmitSecurityApproval && isConflictError(error)) {
        setConflictNotice(true)
        if (bot) {
          refreshLiveItem(bot, itemUid)
        }
      } else {
        setError(botErrorMessage(error))
      }
    }
  }, [
    bot,
    clear,
    decisions,
    draft.customTexts,
    draft.selections,
    draft.submitting,
    itemUid,
    onSubmitSecurityApproval,
    onSubmitted,
    payload.canSubmit,
    payload.skipped,
    payload.text,
    questionId,
    securityApproveLabel,
    setConflictNotice,
    setError,
    setSubmitting
  ])

  const isMultiStep = totalSteps > 1
  const isLastStep = !isMultiStep || activeStep >= totalSteps - 1
  const canConfirm = payload.canSubmit && (isLastStep || payload.allStepsResolved)

  const canAdvanceStep =
    isMultiStep &&
    !isLastStep &&
    Boolean(
      activeDecision &&
      (stepAnswerPreview(activeDecision, draft, activeStep) !== null ||
        draft.skipped.includes(activeStep))
    )

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isImeOwnedKeyboardEvent(event)) {
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      if (canAdvanceStep) {
        setActiveStep(activeStep + 1)
      } else if (canConfirm) {
        void submit()
      }
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {totalSteps > 1 ? (
        <NativeChatDecisionStepProgress
          decisions={decisions}
          draft={draft}
          activeStep={activeStep}
          onSelectStep={setActiveStep}
        />
      ) : null}

      {activeDecision ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-chat-foreground-strong">
            {botItemQuestionLine(activeDecision.question)}
          </p>
          {activeDecision.replies.length > 0 ? (
            <div
              role={activeDecision.multi ? 'group' : 'radiogroup'}
              aria-label={botItemQuestionLine(activeDecision.question)}
              className="flex flex-col gap-1.5"
            >
              {activeDecision.replies.map((option, index) => {
                const selected = activeSelections.includes(option.label)
                const isMulti = activeDecision.multi === true
                return (
                  <button
                    key={option.label}
                    type="button"
                    role={isMulti ? 'checkbox' : 'radio'}
                    aria-checked={selected}
                    disabled={draft.submitting}
                    onClick={() => toggleOption(activeStep, option.label, isMulti)}
                    className={cn(
                      'group/option flex w-full cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
                      selected
                        ? 'border-agent-question bg-agent-question/10 text-chat-foreground-strong'
                        : 'border-question-option-border bg-card text-chat-foreground hover:bg-muted/60'
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'mt-0.5 flex size-4 shrink-0 items-center justify-center border text-2xs transition-colors',
                        isMulti ? 'rounded-xs' : 'rounded-full',
                        selected
                          ? 'border-agent-question bg-agent-question text-primary-foreground'
                          : 'border-question-option-border bg-transparent'
                      )}
                    >
                      {selected ? (
                        isMulti ? (
                          <Check className="size-3 stroke-[2.5]" />
                        ) : (
                          <span className="size-1.5 rounded-full bg-current" />
                        )
                      ) : null}
                    </span>
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-xs bg-muted text-2xs font-medium tabular-nums text-muted-foreground">
                      {index + 1}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-chat-foreground-strong">
                        <span className="break-words">{option.label}</span>
                        {option.recommended ? (
                          <span className="inline-flex shrink-0 items-center rounded-md bg-agent-question/12 px-1.5 py-0.5 text-2xs font-medium text-agent-question-text">
                            {t('bots.items.ask.recommended', 'Recommended')}
                          </span>
                        ) : null}
                      </span>
                      {option.detail ? (
                        <span className="text-xs text-muted-foreground break-words">
                          {option.detail}
                        </span>
                      ) : null}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <ImeTextarea
        rows={2}
        disabled={draft.submitting}
        value={activeCustomText}
        onChange={(event) => setCustomText(activeStep, event.target.value)}
        onKeyDown={handleTextareaKeyDown}
        placeholder={t(
          'components.native-chat.decisionCard.customPlaceholder',
          'Add custom instructions or type your decision…'
        )}
        aria-label={t(
          'components.native-chat.decisionCard.customPlaceholder',
          'Add custom instructions or type your decision…'
        )}
        className="scrollbar-sleek min-h-14 w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm text-chat-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
      />

      {draft.conflictNotice ? (
        <div
          role="status"
          className="flex items-start gap-1.5 rounded-lg border border-border bg-muted px-2.5 py-1.5 text-xs text-chat-foreground"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-agent-question" aria-hidden />
          <span>
            {t(
              'components.native-chat.decisionCard.submitConflict',
              'This question was just updated or closed. Refreshed to the latest state.'
            )}
          </span>
        </div>
      ) : null}

      {draft.error ? (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="break-words">{draft.error}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2 [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring @max-[420px]/card:flex-col @max-[420px]/card:items-stretch">
        {isMultiStep ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={draft.submitting}
            onClick={() => toggleSkip(activeStep, totalSteps)}
          >
            {t('components.native-chat.question.skip', 'Skip')}
          </Button>
        ) : null}
        {isMultiStep && !isLastStep ? (
          <Button
            type="button"
            variant={canConfirm ? 'secondary' : 'default'}
            size="sm"
            disabled={draft.submitting || !canAdvanceStep}
            onClick={() => setActiveStep(activeStep + 1)}
          >
            {t('components.native-chat.question.next', 'Next')}
          </Button>
        ) : null}
        {isLastStep || payload.allStepsResolved ? (
          <Button
            type="button"
            size="sm"
            disabled={(!bot && !onSubmitSecurityApproval) || draft.submitting || !canConfirm}
            onClick={() => void submit()}
          >
            {draft.submitting ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {t('components.native-chat.decisionCard.submittingDecision', 'Submitting…')}
              </>
            ) : (
              t('components.native-chat.decisionCard.submitDecision', 'Confirm decision')
            )}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
