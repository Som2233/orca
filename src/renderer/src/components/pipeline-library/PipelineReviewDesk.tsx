import { useMemo, useRef, useState } from 'react'
import { Archive, Check, Loader2, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PipelineApproveDraftInput,
  PipelineEntry,
  PipelineParameterSlot,
  PipelineScope,
  PipelineUpdateDraftInput
} from '../../../../shared/pipeline-library/pipeline-library-types'
import {
  convertSelectionToParameterSlot,
  extractPipelineParameterSlots
} from '../../../../shared/pipeline-library/pipeline-slot-parser'
import {
  detectLocalAbsolutePaths,
  parsePipelineSopSteps,
  sanitizeLocalAbsolutePaths
} from '../../../../shared/pipeline-library/pipeline-path-sanitizer'
import { estimatePipelineIndexTokens } from '../../../../shared/pipeline-library/pipeline-frontmatter'
import { PipelineSlotCalibrationBar } from './PipelineSlotCalibrationBar'
import { PipelineReviewBodyEditor } from './PipelineReviewBodyEditor'
import { PipelineReviewMetaFields } from './PipelineReviewMetaFields'
import { pipelineSourceKindLabel } from './pipeline-scope-labels'
import {
  buildInitialSlotMetaMap,
  knownSlotsFromMetaMap,
  serializeSlotMetaMap,
  type PipelineReviewDraftCache,
  type PipelineSlotMeta
} from './pipeline-review-draft-cache'

export type { PipelineReviewDraftCache, PipelineSlotMeta } from './pipeline-review-draft-cache'

export type PipelineReviewDeskProps = {
  draft: PipelineEntry
  busy: boolean
  cachedState?: PipelineReviewDraftCache | null
  onCacheChange?: (slug: string, next: PipelineReviewDraftCache) => void
  onSaveDraft: (input: PipelineUpdateDraftInput) => Promise<void>
  onApproveDraft: (input: PipelineApproveDraftInput) => Promise<void>
  onDiscardDraft: (slug: string) => Promise<void>
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

export function PipelineReviewDesk({
  draft,
  busy,
  cachedState,
  onCacheChange,
  onSaveDraft,
  onApproveDraft,
  onDiscardDraft
}: PipelineReviewDeskProps): React.JSX.Element {
  const t = useTranslate()
  const activeCache =
    cachedState && cachedState.baseUpdatedAt === draft.updatedAt ? cachedState : null
  const [name, setName] = useState(activeCache?.name ?? draft.name)
  const [description, setDescription] = useState(activeCache?.description ?? draft.description)
  const [scope, setScope] = useState<PipelineScope>(activeCache?.scope ?? draft.scope)
  const [targetBotsText, setTargetBotsText] = useState(
    activeCache?.targetBotsText ?? draft.targetBots.join(', ')
  )
  const [targetProjectsText, setTargetProjectsText] = useState(
    activeCache?.targetProjectsText ?? draft.targetProjects.join(', ')
  )
  const [body, setBody] = useState(activeCache?.body ?? draft.body)
  const [slots, setSlots] = useState<PipelineParameterSlot[]>(activeCache?.slots ?? draft.slots)
  const [viewMode, setViewMode] = useState<'markdown' | 'cards'>(
    activeCache?.viewMode ?? 'markdown'
  )
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const [selectionHint, setSelectionHint] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const slotMetaMapRef = useRef<Map<string, PipelineSlotMeta>>(
    buildInitialSlotMetaMap(draft, activeCache)
  )

  const persistCache = (overrides: Partial<PipelineReviewDraftCache>): void => {
    if (!onCacheChange) {
      return
    }
    onCacheChange(draft.slug, {
      baseUpdatedAt: draft.updatedAt,
      name: overrides.name ?? name,
      description: overrides.description ?? description,
      scope: overrides.scope ?? scope,
      targetBotsText: overrides.targetBotsText ?? targetBotsText,
      targetProjectsText: overrides.targetProjectsText ?? targetProjectsText,
      body: overrides.body ?? body,
      slots: overrides.slots ?? slots,
      slotMetadata: overrides.slotMetadata ?? serializeSlotMetaMap(slotMetaMapRef.current),
      viewMode: overrides.viewMode ?? viewMode
    })
  }

  const recordSlotsIntoMetaMap = (items: readonly PipelineParameterSlot[]): void => {
    for (const slot of items) {
      slotMetaMapRef.current.set(slot.name, {
        required: slot.required,
        ...(slot.defaultValue !== undefined ? { defaultValue: slot.defaultValue } : {}),
        ...(slot.description !== undefined ? { description: slot.description } : {})
      })
    }
  }

  const detectedPaths = useMemo(() => detectLocalAbsolutePaths(body, slots), [body, slots])
  const sopSteps = useMemo(
    () =>
      parsePipelineSopSteps(body, (index) =>
        t('pipelineLibrary.review.defaultStepTitle', 'Step {{index}}', { index })
      ),
    [body, t]
  )
  const estimatedTokens = useMemo(
    () => estimatePipelineIndexTokens(name, description),
    [name, description]
  )

  const handleBodyChange = (nextBody: string): void => {
    recordSlotsIntoMetaMap(slots)
    const nextSlots = extractPipelineParameterSlots(
      nextBody,
      knownSlotsFromMetaMap(slotMetaMapRef.current, slots)
    )
    recordSlotsIntoMetaMap(nextSlots)
    setBody(nextBody)
    setSlots(nextSlots)
    persistCache({
      body: nextBody,
      slots: nextSlots,
      slotMetadata: serializeSlotMetaMap(slotMetaMapRef.current)
    })
  }

  const handleSanitizeLocalPaths = (): void => {
    recordSlotsIntoMetaMap(slots)
    const result = sanitizeLocalAbsolutePaths(
      body,
      knownSlotsFromMetaMap(slotMetaMapRef.current, slots)
    )
    recordSlotsIntoMetaMap(result.slots)
    setBody(result.markdown)
    setSlots(result.slots)
    setSelectionHint(null)
    persistCache({
      body: result.markdown,
      slots: result.slots,
      slotMetadata: serializeSlotMetaMap(slotMetaMapRef.current)
    })
  }

  const handleConvertSelection = (): void => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    const start = textarea.selectionStart ?? 0
    const end = textarea.selectionEnd ?? 0
    if (end <= start) {
      setSelectionHint(
        t(
          'pipelineLibrary.review.selectTextFirst',
          'Select text in the Markdown editor to convert it into a parameter slot.'
        )
      )
      return
    }
    recordSlotsIntoMetaMap(slots)
    const converted = convertSelectionToParameterSlot(body, start, end)
    const nextSlots = extractPipelineParameterSlots(
      converted.markdown,
      knownSlotsFromMetaMap(slotMetaMapRef.current, slots)
    )
    recordSlotsIntoMetaMap(nextSlots)
    setBody(converted.markdown)
    setSlots(nextSlots)
    setSelectionHint(null)
    persistCache({
      body: converted.markdown,
      slots: nextSlots,
      slotMetadata: serializeSlotMetaMap(slotMetaMapRef.current)
    })
    window.setTimeout(() => {
      textarea.focus()
      textarea.setSelectionRange(converted.selectionStart, converted.selectionEnd)
    }, 0)
  }

  const handleUpdateSlot = (
    slotName: string,
    patch: Partial<Pick<PipelineParameterSlot, 'required' | 'defaultValue' | 'description'>>
  ): void => {
    const nextSlots = slots.map((slot) => (slot.name === slotName ? { ...slot, ...patch } : slot))
    const updatedSlot = nextSlots.find((slot) => slot.name === slotName)
    if (updatedSlot) {
      slotMetaMapRef.current.set(slotName, {
        required: updatedSlot.required,
        ...(updatedSlot.defaultValue !== undefined
          ? { defaultValue: updatedSlot.defaultValue }
          : {}),
        ...(updatedSlot.description !== undefined ? { description: updatedSlot.description } : {})
      })
    }
    setSlots(nextSlots)
    persistCache({
      slots: nextSlots,
      slotMetadata: serializeSlotMetaMap(slotMetaMapRef.current)
    })
  }

  const buildPayload = () => ({
    slug: draft.slug,
    name: name.trim() || draft.name,
    description: description.trim(),
    scope,
    targetBots: scope === 'specific-bots' ? parseCommaList(targetBotsText) : [],
    targetProjects: scope === 'project' ? parseCommaList(targetProjectsText) : [],
    slots,
    body
  })

  const sourceLabel = draft.source?.title?.trim()
    ? draft.source.title.trim()
    : draft.source?.kind?.trim()
      ? pipelineSourceKindLabel(draft.source.kind.trim(), t)
      : ''

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge variant="compactOutline">
            {t('pipelineLibrary.review.stagingBadge', 'Staging · 0 tokens')}
          </Badge>
          <Badge variant="compactMuted">
            {t('pipelineLibrary.review.estimatedIndexTokens', 'Active index: ~{{count}} tokens', {
              count: estimatedTokens
            })}
          </Badge>
          {sourceLabel ? (
            <Badge variant="compactSubtle">
              {t('pipelineLibrary.review.sourceBadge', 'Source: {{source}}', {
                source: sourceLabel
              })}
            </Badge>
          ) : null}
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void onSaveDraft(buildPayload())}
        >
          {t('pipelineLibrary.review.saveDraft', 'Save draft')}
        </Button>
      </div>

      <PipelineReviewMetaFields
        name={name}
        scope={scope}
        targetBotsText={targetBotsText}
        targetProjectsText={targetProjectsText}
        description={description}
        busy={busy}
        onNameChange={(next) => {
          setName(next)
          persistCache({ name: next })
        }}
        onScopeChange={(next) => {
          setScope(next)
          persistCache({ scope: next })
        }}
        onTargetBotsChange={(next) => {
          setTargetBotsText(next)
          persistCache({ targetBotsText: next })
        }}
        onTargetProjectsChange={(next) => {
          setTargetProjectsText(next)
          persistCache({ targetProjectsText: next })
        }}
        onDescriptionChange={(next) => {
          setDescription(next)
          persistCache({ description: next })
        }}
      />

      <PipelineSlotCalibrationBar
        slots={slots}
        detectedPaths={detectedPaths}
        busy={busy}
        canConvertSelection={viewMode === 'markdown'}
        selectionHint={selectionHint}
        onSanitizeLocalPaths={handleSanitizeLocalPaths}
        onConvertSelection={handleConvertSelection}
        onUpdateSlot={handleUpdateSlot}
      />

      <PipelineReviewBodyEditor
        body={body}
        viewMode={viewMode}
        sopSteps={sopSteps}
        busy={busy}
        textareaRef={textareaRef}
        onBodyChange={handleBodyChange}
        onViewModeChange={(nextMode) => {
          setViewMode(nextMode)
          persistCache({ viewMode: nextMode })
        }}
      />

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        {confirmingDiscard ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void onDiscardDraft(draft.slug)}
            >
              {busy ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
              {t('pipelineLibrary.review.confirmDiscard', 'Confirm discard')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirmingDiscard(false)}
            >
              {t('pipelineLibrary.review.cancelDiscard', 'Cancel')}
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive"
            disabled={busy}
            onClick={() => setConfirmingDiscard(true)}
          >
            <Trash2 className="size-3.5" />
            {t('pipelineLibrary.review.discard', 'Discard')}
          </Button>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void onApproveDraft({ ...buildPayload(), enabled: false })}
          >
            <Archive className="size-3.5" />
            {t('pipelineLibrary.review.saveWithoutEnabling', 'Save without enabling')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={busy}
            onClick={() => void onApproveDraft({ ...buildPayload(), enabled: true })}
          >
            {busy ? (
              <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
            ) : (
              <Check className="size-3.5" />
            )}
            {t('pipelineLibrary.review.approveAndEnable', 'Approve & enable')}
          </Button>
        </div>
      </div>
    </div>
  )
}
