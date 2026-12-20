import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
  type PipelineScope
} from '../../../../shared/pipeline-library/pipeline-library-types'
import { pipelineScopeLabel } from './pipeline-scope-labels'

function isPipelineScope(value: string): value is PipelineScope {
  return PIPELINE_SCOPES.some((scope) => scope === value)
}

export function PipelineReviewMetaFields({
  name,
  scope,
  targetBotsText,
  targetProjectsText,
  description,
  busy,
  onNameChange,
  onScopeChange,
  onTargetBotsChange,
  onTargetProjectsChange,
  onDescriptionChange
}: {
  name: string
  scope: PipelineScope
  targetBotsText: string
  targetProjectsText: string
  description: string
  busy: boolean
  onNameChange: (value: string) => void
  onScopeChange: (value: PipelineScope) => void
  onTargetBotsChange: (value: string) => void
  onTargetProjectsChange: (value: string) => void
  onDescriptionChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="pipeline-draft-name" variant="settings">
            {t('pipelineLibrary.review.nameLabel', 'Pipeline name')}
          </Label>
          <Input
            id="pipeline-draft-name"
            value={name}
            onChange={(event) => onNameChange(event.target.value)}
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
                onScopeChange(value)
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
            onChange={(event) => onTargetBotsChange(event.target.value)}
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
            onChange={(event) => onTargetProjectsChange(event.target.value)}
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
          onChange={(event) => onDescriptionChange(event.target.value)}
          placeholder={t(
            'pipelineLibrary.review.descriptionPlaceholder',
            'Concise summary injected when this pipeline is active'
          )}
          disabled={busy}
        />
      </div>
    </>
  )
}
