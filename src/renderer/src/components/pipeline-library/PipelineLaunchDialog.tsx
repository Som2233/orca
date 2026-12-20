import { useEffect, useRef, useState } from 'react'
import { CornerDownLeft, Loader2, Play, Sparkles } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineEntry } from '../../../../shared/pipeline-library/pipeline-library-types'
import type { PipelineLaunchMode } from './pipeline-composer-bridge'

export type PipelineLaunchDialogProps = {
  pipeline: PipelineEntry | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (
    pipeline: PipelineEntry,
    values: Record<string, string>,
    mode: PipelineLaunchMode
  ) => Promise<void>
}

function buildInitialValues(pipeline: PipelineEntry | null): Record<string, string> {
  if (!pipeline) {
    return {}
  }
  const initial: Record<string, string> = {}
  for (const slot of pipeline.slots) {
    initial[slot.name] = slot.defaultValue ?? ''
  }
  return initial
}

async function runLaunchDialogSubmit(args: {
  pipeline: PipelineEntry
  values: Record<string, string>
  mode: PipelineLaunchMode
  onSubmit: PipelineLaunchDialogProps['onSubmit']
  fallbackError: string
  setErrorMessage: (message: string | null) => void
  setSubmittingMode: (mode: PipelineLaunchMode | null) => void
  onOpenChange: (open: boolean) => void
}): Promise<void> {
  args.setErrorMessage(null)
  args.setSubmittingMode(args.mode)
  try {
    await args.onSubmit(args.pipeline, args.values, args.mode)
    args.onOpenChange(false)
  } catch (error) {
    args.setErrorMessage(error instanceof Error ? error.message : args.fallbackError)
  } finally {
    args.setSubmittingMode(null)
  }
}

export function PipelineLaunchDialog({
  pipeline,
  open,
  onOpenChange,
  onSubmit
}: PipelineLaunchDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [values, setValues] = useState<Record<string, string>>(() => buildInitialValues(pipeline))
  const [submittingMode, setSubmittingMode] = useState<PipelineLaunchMode | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const firstInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open || !pipeline || pipeline.slots.length === 0) {
      return
    }
    const timer = window.setTimeout(() => {
      firstInputRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open, pipeline])

  const handleAction = (mode: PipelineLaunchMode): void => {
    if (!pipeline || submittingMode) {
      return
    }
    const missing = pipeline.slots
      .filter(
        (slot) => slot.required && !(values[slot.name] ?? '').trim() && !slot.defaultValue?.trim()
      )
      .map((slot) => slot.name)

    if (missing.length > 0) {
      setErrorMessage(
        t('pipelineLibrary.launch.missingRequired', 'Fill required parameters: {{slots}}', {
          slots: missing.join(', ')
        })
      )
      return
    }

    void runLaunchDialogSubmit({
      pipeline,
      values,
      mode,
      onSubmit,
      fallbackError: t('pipelineLibrary.launch.renderFailed', 'Failed to prepare launch prompt.'),
      setErrorMessage,
      setSubmittingMode,
      onOpenChange
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[460px]"
        onOpenAutoFocus={(event) => {
          if (pipeline && pipeline.slots.length > 0) {
            event.preventDefault()
            firstInputRef.current?.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <Play className="size-4 text-muted-foreground" />
              <span>
                {pipeline
                  ? t('pipelineLibrary.launch.titleWithName', 'Launch {{name}}', {
                      name: pipeline.name
                    })
                  : t('pipelineLibrary.launch.title', 'Launch pipeline')}
              </span>
            </span>
          </DialogTitle>
          <DialogDescription>
            {pipeline?.slots.length
              ? t(
                  'pipelineLibrary.launch.description',
                  'Fill the parameter slots below, then insert into chat input or dispatch immediately.'
                )
              : t(
                  'pipelineLibrary.launch.noSlotsDescription',
                  'This pipeline has no parameter slots. Insert into chat input or dispatch immediately.'
                )}
          </DialogDescription>
        </DialogHeader>

        {pipeline && pipeline.slots.length > 0 ? (
          <form
            className="flex flex-col gap-3 py-1"
            onSubmit={(event) => {
              event.preventDefault()
              handleAction('dispatch')
            }}
          >
            {pipeline.slots.map((slot, index) => {
              const inputId = `pipeline-slot-input-${slot.name}`
              return (
                <div key={slot.name} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor={inputId} variant="dialog-field">
                      <span className="font-mono text-xs">[{slot.name}]</span>
                    </Label>
                    <Badge variant={slot.required ? 'compactOutline' : 'compactMuted'}>
                      {slot.required
                        ? t('pipelineLibrary.slots.required', 'Required')
                        : t('pipelineLibrary.slots.optional', 'Optional')}
                    </Badge>
                  </div>
                  <Input
                    ref={index === 0 ? firstInputRef : undefined}
                    id={inputId}
                    value={values[slot.name] ?? ''}
                    onChange={(event) =>
                      setValues((current) => ({
                        ...current,
                        [slot.name]: event.target.value
                      }))
                    }
                    placeholder={
                      slot.defaultValue
                        ? t('pipelineLibrary.launch.defaultPlaceholder', 'Default: {{value}}', {
                            value: slot.defaultValue
                          })
                        : slot.description ||
                          t('pipelineLibrary.launch.valuePlaceholder', 'Enter value for {{name}}', {
                            name: slot.name
                          })
                    }
                    aria-invalid={
                      errorMessage !== null &&
                      slot.required &&
                      !(values[slot.name] ?? '').trim() &&
                      !slot.defaultValue?.trim()
                    }
                  />
                  {slot.description ? (
                    <p className="text-2xs text-muted-foreground">{slot.description}</p>
                  ) : null}
                </div>
              )
            })}
          </form>
        ) : (
          <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
            <Sparkles className="size-3.5 shrink-0" />
            <span>
              {t('pipelineLibrary.launch.readyNoParameters', 'Ready to launch with no parameters.')}
            </span>
          </div>
        )}

        {errorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage}
          </p>
        ) : null}

        <DialogFooter>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={submittingMode !== null}
              onClick={() => handleAction('insert')}
            >
              {submittingMode === 'insert' ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <CornerDownLeft className="size-3.5" />
              )}
              {t('pipelineLibrary.launch.fillIntoChat', 'Fill into chat input')}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={submittingMode !== null}
              onClick={() => handleAction('dispatch')}
            >
              {submittingMode === 'dispatch' ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Play className="size-3.5" />
              )}
              {t('pipelineLibrary.launch.dispatchNow', 'Dispatch now')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
