import React from 'react'
import { Loader2, Trash2 } from 'lucide-react'
import type {
  BotCapabilitiesSkillDetail,
  BotCapabilitySkillEntry
} from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { SkillShortSummarySection } from './SkillShortSummarySection'

export function CapabilitySkillDetailBody({
  skill,
  skillDetail,
  loadingSkillDetail,
  restrictedView,
  offline,
  actionsDisabled,
  removingKey,
  savingSummary,
  onSaveSummary,
  onClearSummary,
  onRemoveSkill,
  onClose
}: {
  skill: BotCapabilitySkillEntry
  skillDetail: BotCapabilitiesSkillDetail | null
  loadingSkillDetail: boolean
  restrictedView: boolean
  offline: boolean
  actionsDisabled: boolean
  removingKey: string | null
  savingSummary: boolean
  onSaveSummary: (key: string, summary: string) => Promise<boolean>
  onClearSummary: (keys: readonly string[]) => Promise<boolean>
  onRemoveSkill: (folderName: string) => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {t('botCapabilities.detail.location', 'Location')}
        </span>
        <span className="font-mono break-all text-foreground">{skill.displayPath}</span>
      </div>
      {skillDetail && skillDetail.cliHints.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('botCapabilities.detail.linkedCli', 'Referenced CLIs')}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {skillDetail.cliHints.map((hint) => (
              <Badge key={hint.command} variant={hint.present ? 'success' : 'compactWarning'}>
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 rounded-full',
                    hint.present ? 'bg-status-success' : 'bg-status-warning'
                  )}
                />
                {hint.command}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
      <SkillShortSummarySection
        key={skill.id}
        skillId={skill.id}
        skillName={skill.name}
        shortDescription={skill.shortDescription}
        matchedSummaryKey={skill.matchedSummaryKey}
        restrictedView={restrictedView}
        offline={offline}
        saving={savingSummary}
        onSave={onSaveSummary}
        onClear={onClearSummary}
      />
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <span className="text-2xs font-semibold tracking-wider text-muted-foreground">
          {t('botCapabilities.detail.originalSkillContent', 'Original SKILL.md Description & Body')}
        </span>
        {skill.description ? (
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">
              {t('botCapabilities.detail.originalDescription', 'Original description')}
            </span>
            <p className="rounded-md border border-border bg-muted/20 px-2.5 py-2 text-xs break-words text-foreground">
              {skill.description}
            </p>
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          <span className="text-2xs font-medium text-muted-foreground">
            {t('botCapabilities.detail.skillPreview', 'SKILL.md preview')}
          </span>
          {loadingSkillDetail ? (
            <div className="flex items-center gap-2 py-3 text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>{t('botCapabilities.detail.loading', 'Loading…')}</span>
            </div>
          ) : (
            <pre className="scrollbar-sleek max-h-80 overflow-y-auto rounded-md border border-border bg-muted/30 p-2.5 font-mono text-2xs break-words whitespace-pre-wrap text-foreground">
              {skillDetail?.content ||
                skill.description ||
                t('botCapabilities.detail.emptyPreview', 'No preview available.')}
            </pre>
          )}
          {skillDetail?.truncated ? (
            <span className="text-2xs text-muted-foreground">
              {t('botCapabilities.detail.previewTruncated', 'Preview truncated to 32 KB.')}
            </span>
          ) : null}
        </div>
      </div>
      {skill.removable && skill.folderName && !actionsDisabled ? (
        <div className="pt-2">
          <Button
            type="button"
            variant="destructive"
            size="xs"
            disabled={removingKey === `skill:${skill.folderName}`}
            onClick={async () => {
              if (!skill.folderName) {
                return
              }
              const removed = await onRemoveSkill(skill.folderName)
              if (removed) {
                onClose()
              }
            }}
          >
            <Trash2 />
            {t('botCapabilities.actions.removeFromBot', 'Remove from this bot')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
