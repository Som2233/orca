import React, { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { MAX_SKILL_SUMMARY_LENGTH } from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

export function SkillShortSummarySection({
  skillId,
  shortDescription,
  matchedSummaryKey,
  restrictedView,
  offline,
  saving,
  onSave,
  onClear
}: {
  skillId: string
  shortDescription?: string
  matchedSummaryKey?: string
  restrictedView: boolean
  offline: boolean
  saving: boolean
  onSave: (key: string, summary: string) => Promise<boolean>
  onClear: (key: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(shortDescription ?? '')

  useEffect(() => {
    setDraft(shortDescription ?? '')
  }, [shortDescription])

  const targetKey = matchedSummaryKey ?? skillId
  const normalizedDraft = draft.replace(/[\r\n]+/g, ' ').trim()
  const hasSavedSummary = Boolean(shortDescription)
  const unchanged = normalizedDraft === (shortDescription ?? '')
  const canSave =
    !restrictedView &&
    !offline &&
    !saving &&
    normalizedDraft.length > 0 &&
    normalizedDraft.length <= MAX_SKILL_SUMMARY_LENGTH &&
    !unchanged
  const canClear = !restrictedView && !offline && !saving && hasSavedSummary

  const handleSave = async (): Promise<void> => {
    if (!canSave) {
      return
    }
    const ok = await onSave(targetKey, normalizedDraft)
    if (ok) {
      setDraft(normalizedDraft)
    }
  }

  const handleClear = async (): Promise<void> => {
    if (!canClear) {
      return
    }
    const ok = await onClear(targetKey)
    if (ok) {
      setDraft('')
    }
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {t('botCapabilities.detail.shortSummary', 'Panel Short Summary')}
        </span>
        {!restrictedView ? (
          <span className="text-2xs text-muted-foreground tabular-nums">
            {draft.length}/{MAX_SKILL_SUMMARY_LENGTH}
          </span>
        ) : null}
      </div>
      <p className="text-2xs text-muted-foreground">
        {t(
          'botCapabilities.detail.shortSummaryNotice',
          'Shown only in Capabilities panel; does not modify SKILL.md'
        )}
      </p>
      {restrictedView ? (
        shortDescription ? (
          <p className="text-xs break-words text-foreground">{shortDescription}</p>
        ) : (
          <p className="text-xs text-muted-foreground italic">
            {t('botCapabilities.detail.shortSummaryEmpty', 'No custom short summary set.')}
          </p>
        )
      ) : (
        <>
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={MAX_SKILL_SUMMARY_LENGTH}
            rows={2}
            disabled={offline || saving}
            placeholder={t(
              'botCapabilities.detail.shortSummaryPlaceholder',
              'Add a concise 1-line summary for this panel…'
            )}
            aria-label={t('botCapabilities.detail.shortSummary', 'Panel Short Summary')}
            className="min-h-14 resize-none"
          />
          <div className="flex items-center justify-end gap-1.5">
            {hasSavedSummary ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!canClear}
                onClick={() => void handleClear()}
              >
                {t('botCapabilities.actions.clearSummary', 'Clear')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!canSave}
              onClick={() => void handleSave()}
            >
              {saving ? <Loader2 className="animate-spin" /> : null}
              {t('botCapabilities.actions.saveSummary', 'Save')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
