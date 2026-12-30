// Right-side split deliverable reader reusing the CAS reader & CommentMarkdown engine (Module 3).
import { useEffect, useState } from 'react'
import { Code, Copy, Eye, FolderOpen, X } from 'lucide-react'
import { toast } from 'sonner'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import {
  readCasDeliverableClient,
  type CasDeliverableReadResponse
} from '@/components/artifacts/deliverables-cas-client'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { formatBytesOneDecimal } from '#shared/text/format-bytes'
import type { LongTermProgramDeliverableView } from './programs-client'

export function ProgramDeliverableReaderDrawer({
  deliverable,
  onClose
}: {
  deliverable: LongTermProgramDeliverableView | null
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [preview, setPreview] = useState<CasDeliverableReadResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [showRawSource, setShowRawSource] = useState(false)

  useEffect(() => {
    if (!deliverable) {
      setPreview(null)
      setLoading(false)
      setShowRawSource(false)
      return
    }
    if (!deliverable.previewable) {
      setPreview(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setShowRawSource(false)
    void readCasDeliverableClient({
      sha256: deliverable.sha256,
      fileName: deliverable.fileName,
      includePreview: true
    })
      .then((res) => {
        if (!cancelled) {
          setPreview(res)
          setLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreview(null)
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [deliverable])

  if (!deliverable) {
    return null
  }

  const handleCopy = (): void => {
    if (!preview?.previewText) {
      return
    }
    void navigator.clipboard
      .writeText(preview.previewText)
      .then(() =>
        toast.success(
          t('components.native-chat.deliverableArtifact.copied', 'Copied text to clipboard')
        )
      )
      .catch(() =>
        toast.error(
          t('components.native-chat.deliverableArtifact.copyFailed', 'Could not copy text')
        )
      )
  }

  return (
    <aside
      data-program-deliverable-reader=""
      aria-label={deliverable.title}
      className="flex min-h-0 w-full shrink-0 flex-col border-l border-border bg-background lg:w-[420px] xl:w-[480px]"
    >
      <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
        <FileTypeIcon filePath={deliverable.fileName} className="size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-foreground">{deliverable.title}</p>
          <p className="truncate text-2xs text-muted-foreground">
            {deliverable.fileName} · {formatBytesOneDecimal(deliverable.sizeBytes)}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t(
            'components.native-chat.deliverableArtifact.showInFolder',
            'Show in folder'
          )}
          onClick={() =>
            void revealInFileManager(deliverable.resolvedPath, LOCAL_EXECUTION_HOST_ID)
          }
        >
          <FolderOpen className="size-3.5" aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t('common.close', 'Close')}
          onClick={onClose}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-4 py-3 text-xs leading-relaxed">
        {loading ? (
          <p className="text-muted-foreground">
            {t('components.native-chat.deliverableArtifact.loadingPreview', 'Loading preview…')}
          </p>
        ) : preview?.previewText !== undefined ? (
          <>
            <div className="mb-2.5 flex items-center justify-end gap-1.5">
              {deliverable.mimeKind === 'markdown' ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowRawSource((prev) => !prev)}
                >
                  {showRawSource ? (
                    <>
                      <Eye className="mr-1 size-3" aria-hidden />
                      {t('artifacts.casLibrary.formattedView', 'Formatted')}
                    </>
                  ) : (
                    <>
                      <Code className="mr-1 size-3" aria-hidden />
                      {t('artifacts.casLibrary.sourceView', 'Source')}
                    </>
                  )}
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="xs" onClick={handleCopy}>
                <Copy className="mr-1 size-3" aria-hidden />
                {t('components.native-chat.deliverableArtifact.copyFullText', 'Copy full text')}
              </Button>
            </div>
            {deliverable.mimeKind === 'markdown' && !showRawSource ? (
              <CommentMarkdown
                content={preview.previewText}
                variant="document"
                renderMermaid={false}
                unknownHtmlAsText
                singleTildeStrikethrough={false}
              />
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-2xs text-foreground">
                {preview.previewText}
              </pre>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">
            {t(
              'components.native-chat.deliverableArtifact.previewUnavailable',
              'Inline preview unavailable.'
            )}
          </p>
        )}
      </div>
    </aside>
  )
}
