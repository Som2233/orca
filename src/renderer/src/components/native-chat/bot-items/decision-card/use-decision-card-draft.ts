import { useCallback, useSyncExternalStore } from 'react'
export {
  buildDecisionSubmissionPayload,
  stepAnswerPreview,
  type DecisionSubmissionPayload
} from './decision-card-draft-payload'

export type DecisionCardDraft = {
  selections: Readonly<Record<number, readonly string[]>>
  customTexts: Readonly<Record<number, string>>
  skipped: readonly number[]
  activeStep: number
  submitting: boolean
  error: string | null
  conflictNotice: boolean
}

export const EMPTY_DECISION_CARD_DRAFT: DecisionCardDraft = {
  selections: {},
  customTexts: {},
  skipped: [],
  activeStep: 0,
  submitting: false,
  error: null,
  conflictNotice: false
}

const MAX_DECISION_CARD_DRAFTS = 100
const drafts = new Map<string, DecisionCardDraft>()
const listeners = new Map<string, Set<() => void>>()
const globalListeners = new Set<() => void>()

function trimDraftsIfNeeded(): void {
  if (drafts.size <= MAX_DECISION_CARD_DRAFTS) {
    return
  }
  for (const [candidateKey, candidateDraft] of drafts) {
    if (drafts.size <= MAX_DECISION_CARD_DRAFTS) {
      break
    }
    if (!candidateDraft.submitting) {
      drafts.delete(candidateKey)
    }
  }
}

function emit(key: string): void {
  const bucket = listeners.get(key)
  if (bucket) {
    for (const listener of bucket) {
      listener()
    }
  }
  for (const listener of globalListeners) {
    listener()
  }
}

export function decisionCardDraftKey(
  botKey: string,
  itemUid: string,
  questionId?: string | null
): string {
  return `${botKey}:${itemUid}:${questionId ?? 'default'}`
}

export function getDecisionCardDraft(key: string): DecisionCardDraft {
  return drafts.get(key) ?? EMPTY_DECISION_CARD_DRAFT
}

export function updateDecisionCardDraft(
  key: string,
  updater: (current: DecisionCardDraft) => DecisionCardDraft
): void {
  const current = getDecisionCardDraft(key)
  const next = updater(current)
  if (next === current) {
    return
  }
  drafts.delete(key)
  drafts.set(key, next)
  trimDraftsIfNeeded()
  emit(key)
}

export function clearDecisionCardDraft(key: string): void {
  if (!drafts.has(key)) {
    return
  }
  drafts.delete(key)
  emit(key)
}

export function isDecisionCardSubmittingByUid(itemUid: string): boolean {
  const needle = `:${itemUid}:`
  for (const [key, draft] of drafts) {
    if (draft.submitting && key.includes(needle)) {
      return true
    }
  }
  return false
}

export function subscribeDecisionCardDraft(key: string, listener: () => void): () => void {
  let bucket = listeners.get(key)
  if (!bucket) {
    bucket = new Set()
    listeners.set(key, bucket)
  }
  bucket.add(listener)
  return () => {
    bucket?.delete(listener)
    if (bucket && bucket.size === 0) {
      listeners.delete(key)
    }
  }
}

export function subscribeAllDecisionCardDrafts(listener: () => void): () => void {
  globalListeners.add(listener)
  return () => {
    globalListeners.delete(listener)
  }
}

export function resetDecisionCardDraftStore(): void {
  drafts.clear()
  for (const bucket of listeners.values()) {
    for (const listener of bucket) {
      listener()
    }
  }
  for (const listener of globalListeners) {
    listener()
  }
}

export function useDecisionCardDraft(key: string): {
  draft: DecisionCardDraft
  toggleOption: (stepIndex: number, label: string, multi: boolean) => void
  setCustomText: (stepIndex: number, text: string) => void
  toggleSkip: (stepIndex: number, totalSteps: number) => void
  setActiveStep: (stepIndex: number) => void
  setSubmitting: (submitting: boolean) => void
  setError: (error: string | null) => void
  setConflictNotice: (conflictNotice: boolean) => void
  clear: () => void
} {
  const subscribe = useCallback(
    (listener: () => void) => subscribeDecisionCardDraft(key, listener),
    [key]
  )
  const snapshot = useCallback(() => getDecisionCardDraft(key), [key])
  const draft = useSyncExternalStore(subscribe, snapshot)

  const toggleOption = useCallback(
    (stepIndex: number, label: string, multi: boolean) => {
      updateDecisionCardDraft(key, (current) => {
        const prev = current.selections[stepIndex] ?? []
        let nextList: readonly string[]
        if (multi) {
          nextList = prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label]
        } else {
          nextList = prev.length === 1 && prev[0] === label ? [] : [label]
        }
        return {
          ...current,
          selections: { ...current.selections, [stepIndex]: nextList },
          skipped: current.skipped.filter((index) => index !== stepIndex),
          error: null,
          conflictNotice: false
        }
      })
    },
    [key]
  )

  const setCustomText = useCallback(
    (stepIndex: number, text: string) => {
      updateDecisionCardDraft(key, (current) => ({
        ...current,
        customTexts: { ...current.customTexts, [stepIndex]: text },
        skipped: text.trim()
          ? current.skipped.filter((index) => index !== stepIndex)
          : current.skipped,
        error: null,
        conflictNotice: false
      }))
    },
    [key]
  )

  const toggleSkip = useCallback(
    (stepIndex: number, totalSteps: number) => {
      updateDecisionCardDraft(key, (current) => {
        const already = current.skipped.includes(stepIndex)
        const nextSkipped = already
          ? current.skipped.filter((index) => index !== stepIndex)
          : [...current.skipped, stepIndex]
        const nextSelections = { ...current.selections }
        const nextCustomTexts = { ...current.customTexts }
        if (!already) {
          delete nextSelections[stepIndex]
          delete nextCustomTexts[stepIndex]
        }
        const nextStep = !already && stepIndex + 1 < totalSteps ? stepIndex + 1 : current.activeStep
        return {
          ...current,
          selections: nextSelections,
          customTexts: nextCustomTexts,
          skipped: nextSkipped,
          activeStep: nextStep,
          error: null
        }
      })
    },
    [key]
  )

  const setActiveStep = useCallback(
    (stepIndex: number) => {
      updateDecisionCardDraft(key, (current) => ({
        ...current,
        activeStep: stepIndex
      }))
    },
    [key]
  )

  const setSubmitting = useCallback(
    (submitting: boolean) => {
      updateDecisionCardDraft(key, (current) => ({
        ...current,
        submitting,
        ...(submitting ? { error: null, conflictNotice: false } : {})
      }))
    },
    [key]
  )

  const setError = useCallback(
    (error: string | null) => {
      updateDecisionCardDraft(key, (current) => ({ ...current, error }))
    },
    [key]
  )

  const setConflictNotice = useCallback(
    (conflictNotice: boolean) => {
      updateDecisionCardDraft(key, (current) => ({ ...current, conflictNotice }))
    },
    [key]
  )

  const clear = useCallback(() => {
    clearDecisionCardDraft(key)
  }, [key])

  return {
    draft,
    toggleOption,
    setCustomText,
    toggleSkip,
    setActiveStep,
    setSubmitting,
    setError,
    setConflictNotice,
    clear
  }
}
