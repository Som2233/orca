import { useMemo, useRef, useState } from 'react'
import { Archive, Check, Code2, ListOrdered, Loader2, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  PIPELINE_SCOPES,
  type PipelineApproveDraftInput,
  type PipelineEntry,
  type PipelineParameterSlot,
  type PipelineScope,
  type PipelineUpdateDraftInput
} from '../../../../shared/pipeline-library/pipeline-library-types'
import {
  convertSelectionToParameterSlot,
  detectLocalAbsolutePaths,
  extractPipelineParameterSlots,
  parsePipelineSopSteps,
  sanitizeLocalAbsolutePaths
} from '../../../../shared/pipeline-library/pipeline-slot-parser'
import { estimatePipelineIndexTokens } from '../../../../shared/pipeline-library/pipeline-frontmatter'
import { pipelineScopeLabel } from './pipeline-scope-labels'
import { PipelineSlotCalibrationBar } from './PipelineSlotCalibrationBar'

export type PipelineReviewDeskProps = {
  draft: PipelineEntry
  busy: boolean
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

function isPipelineScope(value: string): value is PipelineScope {
  return PIPELINE_SCOPES.some((scope) => scope === value)
}

export function PipelineReviewDesk({
  draft,
  busy,
  onSaveDraft,
  onApproveDraft,
  onDiscardDraft
}: PipelineReviewDeskProps): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState(draft.name)
  const [description, setDescription] = useState(draft.description)
  const [scope, setScope] = useState<PipelineScope>(draft.scope)
  const [targetBotsText, setTargetBotsText] = useState(draft.targetBots.join(', '))
  const [targetProjectsText, setTargetProjectsText] = useState(draft.targetProjects.join(', '))
  const [body, setBody] = useState(draft.body)
  const [slots, setSlots] = useState<PipelineParameterSlot[]>(draft.slots)
  const [viewMode, setViewMode] = useState<'markdown' | 'cards'>('markdown')
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const [selectionHint, setSelectionHint] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const detectedPaths = useMemo(() => detectLocalAbsolutePaths(body), [body])
  const sopSteps = useMemo(() => parsePipelineSopSteps(body), [body])
  const estimatedTokens = useMemo(
    () => estimatePipelineIndexTokens(name, description),
    [name, description]
  )

  const handleBodyChange = (nextBody: string): void => {
    setBody(nextBody)
    setSlots((current) => extractPipelineParameterSlots(nextBody, current))
  }

  const handleSanitizeLocalPaths = (): void => {
    const result = sanitizeLocalAbsolutePaths(body, slots)
    setBody(result.markdown)
    setSlots(result.slots)
    setSelectionHint(null)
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
    const converted = convertSelectionToParameterSlot(body, start, end)
    setBody(converted.markdown)
    setSlots((current) => extractPipelineParameterSlots(converted.markdown, current))
    setSelectionHint(null)
    window.setTimeout(() => {
      textarea.focus()
      textarea.setSelectionRange(converted.selectionStart, converted.selectionEnd)
    }, 0)
  }

  const handleUpdateSlot = (
    slotName: string,
    patch: Partial<Pick<PipelineParameterSlot, 'required' | 'defaultValue' | 'description'>>
  ): void => {
    setSlots((current) =>
      current.map((slot) => (slot.name === slotName ? { ...slot, ...patch } : slot))
    )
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
          {draft.source?.title || draft.source?.kind ? (
            <Badge variant="compactSubtle">
              {t('pipelineLibrary.review.sourceBadge', 'Source: {{source}}', {
                source: draft.source.title || draft.source.kind || ''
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

      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="pipeline-draft-name" variant="settings">
            {t('pipelineLibrary.review.nameLabel', 'Pipeline name')}
          </Label>
          <Input
            id="pipeline-draft-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="pipeline-draft-scope" variant="settings">
            {t('pipelineLibrary.review.scopeLabel', 'Injection scope')}
          </Label>
          <Select
            value={scope}
            onValueChange={(value) => {
              if (isPipelineScope(value)) {
                setScope(value)
              }
            }}
            disabled={busy}
          >
            <SelectTrigger id="pipeline-draft-scope" size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PIPELINE_SCOPES.map((option) => (
                <SelectItem key={option} value={option}>
                  {pipelineScopeLabel(option, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {scope === 'specific-bots' ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="pipeline-target-bots" variant="settings">
            {t('pipelineLibrary.review.targetBotsLabel', 'Target bot IDs (comma-separated)')}
          </Label>
          <Input
            id="pipeline-target-bots"
            value={targetBotsText}
            onChange={(event) => setTargetBotsText(event.target.value)}
            placeholder={t('pipelineLibrary.review.targetBotsPlaceholder', 'bot-a, bot-b')}
            disabled={busy}
          />
        </div>
      ) : null}

      {scope === 'project' ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="pipeline-target-projects" variant="settings">
            {t('pipelineLibrary.review.targetProjectsLabel', 'Target projects (comma-separated)')}
          </Label>
          <Input
            id="pipeline-target-projects"
            value={targetProjectsText}
            onChange={(event) => setTargetProjectsText(event.target.value)}
            placeholder={t(
              'pipelineLibrary.review.targetProjectsPlaceholder',
              'project-alpha, project-beta'
            )}
            disabled={busy}
          />
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <Label htmlFor="pipeline-draft-description" variant="settings">
          {t('pipelineLibrary.review.descriptionLabel', 'Index summary')}
        </Label>
        <Input
          id="pipeline-draft-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t(
            'pipelineLibrary.review.descriptionPlaceholder',
            'Concise summary injected when this pipeline is active'
          )}
          disabled={busy}
        />
      </div>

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

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">
            {t('pipelineLibrary.review.sopBodyHeading', 'Pipeline instructions')}
          </span>
          <div className="inline-flex items-center rounded-md border border-border bg-muted/50 p-0.5">
            <Button
              type="button"
              size="xs"
              variant={viewMode === 'cards' ? 'secondary' : 'ghost'}
              onClick={() => setViewMode('cards')}
            >
              <ListOrdered className="size-3" />
              {t('pipelineLibrary.review.viewCards', 'SOP cards')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={viewMode === 'markdown' ? 'secondary' : 'ghost'}
              onClick={() => setViewMode('markdown')}
            >
              <Code2 className="size-3" />
              {t('pipelineLibrary.review.viewMarkdown', 'Markdown')}
            </Button>
          </div>
        </div>

        {viewMode === 'markdown' ? (
          <Textarea
            ref={textareaRef}
            variant="code"
            value={body}
            onChange={(event) => handleBodyChange(event.target.value)}
            rows={9}
            aria-label={t('pipelineLibrary.review.markdownEditorAria', 'Pipeline Markdown body')}
            disabled={busy}
          />
        ) : (
          <div className="flex flex-col gap-2">
            {sopSteps.length === 0 ? (
              <p className="rounded-md border border-border bg-card p-3 text-xs text-muted-foreground">
                {t('pipelineLibrary.review.emptySteps', 'No steps detected yet.')}
              </p>
            ) : (
              sopSteps.map((step) => (
                <div
                  key={`${step.index}-${step.title}`}
                  className="rounded-lg border border-border bg-card p-3"
                >
                  <div className="mb-1 flex items-center gap-2">
                    <Badge variant="compactOutline">{step.index}</Badge>
                    <h4 className="text-xs font-medium text-foreground">{step.title}</h4>
                  </div>
                  {step.content ? (
                    <pre className="whitespace-pre-wrap font-mono text-2xs text-muted-foreground">
                      {step.content}
                    </pre>
                  ) : null}
                </div>
              ))
            )}
          </div>
        )}
      </div>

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
            onClick={() =>
              void onApproveDraft({
                ...buildPayload(),
                enabled: false
              })
            }
          >
            <Archive className="size-3.5" />
            {t('pipelineLibrary.review.saveWithoutEnabling', 'Save without enabling')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={busy}
            onClick={() =>
              void onApproveDraft({
                ...buildPayload(),
                enabled: true
              })
            }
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
