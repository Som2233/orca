import { AlertTriangle, Sparkles, Wand2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PipelineDetectedLocalPath,
  PipelineParameterSlot
} from '../../../../shared/pipeline-library/pipeline-library-types'

export type PipelineSlotCalibrationBarProps = {
  slots: readonly PipelineParameterSlot[]
  detectedPaths: readonly PipelineDetectedLocalPath[]
  busy: boolean
  canConvertSelection: boolean
  selectionHint: string | null
  onSanitizeLocalPaths: () => void
  onConvertSelection: () => void
  onUpdateSlot: (
    slotName: string,
    patch: Partial<Pick<PipelineParameterSlot, 'required' | 'defaultValue' | 'description'>>
  ) => void
}

export function PipelineSlotCalibrationBar({
  slots,
  detectedPaths,
  busy,
  canConvertSelection,
  selectionHint,
  onSanitizeLocalPaths,
  onConvertSelection,
  onUpdateSlot
}: PipelineSlotCalibrationBarProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <>
      {detectedPaths.length > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-text"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <div className="min-w-0">
              <p className="font-medium">
                {t(
                  'pipelineLibrary.review.localPathsDetected',
                  'Detected {{count}} hardcoded local path(s)',
                  { count: detectedPaths.length }
                )}
              </p>
              <p className="truncate font-mono text-2xs opacity-90">
                {detectedPaths.map((item) => item.rawPath).join(', ')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={onSanitizeLocalPaths}
          >
            <Wand2 className="size-3" />
            {t('pipelineLibrary.review.replaceLocalPaths', 'Replace with [target_path]')}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-muted-foreground" />
            <span className="text-xs font-medium text-foreground">
              {t('pipelineLibrary.review.slotsHeading', 'Parameter slots ({{count}})', {
                count: slots.length
              })}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy || !canConvertSelection}
            onClick={onConvertSelection}
          >
            {t('pipelineLibrary.review.convertSelection', 'Convert selection to [slot]')}
          </Button>
        </div>
        {selectionHint ? <p className="text-2xs text-muted-foreground">{selectionHint}</p> : null}

        {slots.length === 0 ? (
          <p className="text-2xs text-muted-foreground">
            {t(
              'pipelineLibrary.review.noSlotsHint',
              'Use [parameter_name] or select text in Markdown to extract reusable parameter slots.'
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {slots.map((slot) => (
              <div
                key={slot.name}
                className="grid items-center gap-2 rounded-md border border-border bg-background px-2.5 py-2 sm:grid-cols-[auto_1fr_1fr_auto]"
              >
                <Badge variant="compactOutline">
                  <span className="font-mono">[{slot.name}]</span>
                </Badge>
                <Input
                  density="compact"
                  value={slot.defaultValue ?? ''}
                  onChange={(event) =>
                    onUpdateSlot(slot.name, { defaultValue: event.target.value })
                  }
                  placeholder={t('pipelineLibrary.review.slotDefaultPlaceholder', 'Default value')}
                  aria-label={t(
                    'pipelineLibrary.review.slotDefaultAria',
                    'Default value for {{name}}',
                    { name: slot.name }
                  )}
                  disabled={busy}
                />
                <Input
                  density="compact"
                  value={slot.description ?? ''}
                  onChange={(event) => onUpdateSlot(slot.name, { description: event.target.value })}
                  placeholder={t('pipelineLibrary.review.slotDescriptionPlaceholder', 'Slot hint')}
                  aria-label={t(
                    'pipelineLibrary.review.slotDescriptionAria',
                    'Description for {{name}}',
                    { name: slot.name }
                  )}
                  disabled={busy}
                />
                <label className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                  <Checkbox
                    checked={slot.required}
                    onCheckedChange={(checked) =>
                      onUpdateSlot(slot.name, { required: checked === true })
                    }
                    disabled={busy}
                  />
                  <span>{t('pipelineLibrary.slots.required', 'Required')}</span>
                </label>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
