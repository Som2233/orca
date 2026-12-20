import type { RefObject } from 'react'
import { Code2, ListOrdered } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineSopStep } from '../../../../shared/pipeline-library/pipeline-library-types'

export function PipelineReviewBodyEditor({
  body,
  viewMode,
  sopSteps,
  busy,
  textareaRef,
  onBodyChange,
  onViewModeChange
}: {
  body: string
  viewMode: 'markdown' | 'cards'
  sopSteps: readonly PipelineSopStep[]
  busy: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  onBodyChange: (nextBody: string) => void
  onViewModeChange: (nextMode: 'markdown' | 'cards') => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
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
            onClick={() => onViewModeChange('cards')}
          >
            <ListOrdered className="size-3" />
            {t('pipelineLibrary.review.viewCards', 'SOP cards')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={viewMode === 'markdown' ? 'secondary' : 'ghost'}
            onClick={() => onViewModeChange('markdown')}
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
          onChange={(event) => onBodyChange(event.target.value)}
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
  )
}
