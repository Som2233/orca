import { useTranslate } from '@/i18n/use-translate'

function trimOuterBlankLines(text: string): string | null {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  let start = 0
  while (start < lines.length && lines[start].trim().length === 0) {
    start += 1
  }
  let end = lines.length
  while (end > start && lines[end - 1].trim().length === 0) {
    end -= 1
  }
  if (start >= end) {
    return null
  }
  return lines.slice(start, end).join('\n')
}

export function UpdateReleaseNotesBox({
  releaseNotes
}: {
  releaseNotes?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const displayText = typeof releaseNotes === 'string' ? trimOuterBlankLines(releaseNotes) : null
  if (!displayText) {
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
        {displayText}
      </div>
    </div>
  )
}
