import React, { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { MAX_SKILL_SUMMARY_LENGTH } from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import {
  isValidSkillSummaryKey,
  normalizeSkillSummaryKey
} from '../../../../../shared/bot-capabilities/bot-capabilities-sanitizers'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

function collectClearSummaryKeys(
  matchedSummaryKey: string | undefined,
  skillId: string,
  skillName: string
): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const candidate of [matchedSummaryKey, skillId, skillName]) {
    if (!candidate) {
      continue
    }
    const normalized = normalizeSkillSummaryKey(candidate)
    if (isValidSkillSummaryKey(normalized) && !seen.has(normalized)) {
      seen.add(normalized)
      keys.push(normalized)
    }
  }
  return keys
}

export function SkillShortSummarySection({
  skillId,
  skillName,
  shortDescription,
  matchedSummaryKey,
  restrictedView,
  offline,
  saving,
  onSave,
  onClear
}: {
  skillId: string
  skillName: string
  shortDescription?: string
  matchedSummaryKey?: string
  restrictedView: boolean
  offline: boolean
  saving: boolean
  onSave: (key: string, summary: string) => Promise<boolean>
  onClear: (keys: readonly string[]) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(shortDescription ?? '')

  useEffect(() => {
    setDraft(shortDescription ?? '')
  }, [shortDescription])

  const targetKey = matchedSummaryKey ?? skillId
  const clearKeys = collectClearSummaryKeys(matchedSummaryKey, skillId, skillName)
  const normalizedDraft = draft.replace(/[\r\n]+/g, ' ').trim()
  const draftCodePointLength = Array.from(draft).length
  const normalizedLength = Array.from(normalizedDraft).length
  const hasSavedSummary = Boolean(shortDescription)
  const unchanged = normalizedDraft === (shortDescription ?? '')
  const canSave =
    !restrictedView &&
    !offline &&
    !saving &&
    normalizedLength > 0 &&
    normalizedLength <= MAX_SKILL_SUMMARY_LENGTH &&
    !unchanged
  const canClear = !restrictedView && !offline && !saving && hasSavedSummary && clearKeys.length > 0

  const handleSave = async (): Promise<void> => {
    if (!canSave) {
      return
    }
    await onSave(targetKey, normalizedDraft)
  }

  const handleClear = async (): Promise<void> => {
    if (!canClear) {
      return
    }
    await onClear(clearKeys)
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {t('botCapabilities.detail.shortSummary', 'Panel Short Summary')}
        </span>
        {!restrictedView ? (
          <span className="text-2xs text-muted-foreground tabular-nums">
            {draftCodePointLength}/{MAX_SKILL_SUMMARY_LENGTH}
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
