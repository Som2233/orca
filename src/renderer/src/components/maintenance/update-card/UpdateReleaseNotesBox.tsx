import { useTranslate } from '@/i18n/use-translate'
import {
  normalizeReleaseNotes,
  type RawReleaseNotes
} from '../../../../../shared/updater/release-notes'

export function UpdateReleaseNotesBox({
  releaseNotes
}: {
  releaseNotes?: RawReleaseNotes
}): React.JSX.Element | null {
  const t = useTranslate()
  const normalized = normalizeReleaseNotes(releaseNotes)
  if (!normalized) {
    return null
  }
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/40 p-2.5">
      <p className="text-2xs font-medium text-muted-foreground">
        {t('updates.releaseNotes.heading', "What's new")}
      </p>
      <div
        role="region"
        aria-label={t('updates.releaseNotes.ariaLabel', 'Release notes')}
        tabIndex={0}
        className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90 scrollbar-sleek"
      >
        {normalized}
      </div>
    </div>
  )
}
