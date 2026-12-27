// SHA-256 CAS Deduplicated Deliverable Library view independent of chat lifecycle (SRC-36).
import { useCallback, useEffect, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Code,
  Copy,
  Eye,
  FolderOpen,
  RefreshCw,
  Search
} from 'lucide-react'
import { toast } from 'sonner'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { formatBytesOneDecimal } from '#shared/text/format-bytes'
import {
  listCasDeliverablesClient,
  readCasDeliverableClient,
  type CasDeliverableItemView,
  type CasDeliverableReadResponse
} from './deliverables-cas-client'

function CasDeliverablePreviewPanel({
  item,
  loadingPreview,
  preview,
  showRawSource,
  onToggleRawSource,
  onCopy
}: {
  item: CasDeliverableItemView
  loadingPreview: boolean
  preview: CasDeliverableReadResponse | null
  showRawSource: boolean
  onToggleRawSource: () => void
  onCopy: () => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="border-t border-border/60 bg-muted/15 px-3 py-2.5">
      {loadingPreview ? (
        <p className="text-xs text-muted-foreground">
          {t('components.native-chat.deliverableArtifact.loadingPreview', 'Loading preview…')}
        </p>
      ) : preview?.previewText !== undefined ? (
        <>
          <div className="mb-2 flex items-center justify-end gap-1.5">
            {item.mimeKind === 'markdown' ? (
              <Button type="button" variant="ghost" size="xs" onClick={onToggleRawSource}>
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
            <Button type="button" variant="ghost" size="xs" onClick={onCopy}>
              <Copy className="mr-1 size-3" aria-hidden />
              {t('components.native-chat.deliverableArtifact.copyFullText', 'Copy full text')}
            </Button>
          </div>
          <div className="scrollbar-sleek max-h-80 overflow-y-auto pr-1 text-xs leading-relaxed">
            {item.mimeKind === 'markdown' && !showRawSource ? (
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
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.native-chat.deliverableArtifact.previewUnavailable',
            'Inline preview unavailable.'
          )}
        </p>
      )}
    </div>
  )
}

function CasDeliverableRow({ item }: { item: CasDeliverableItemView }): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const [showRawSource, setShowRawSource] = useState(false)
  const [showDrafts, setShowDrafts] = useState(false)
  const [preview, setPreview] = useState<CasDeliverableReadResponse | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)

  const handleTogglePreview = async (): Promise<void> => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (preview || loadingPreview || !item.previewable) {
      return
    }
    setLoadingPreview(true)
    try {
      const result = await readCasDeliverableClient({
        sha256: item.sha256,
        fileName: item.fileName,
        includePreview: true
      })
      setPreview(result)
      setLoadingPreview(false)
    } catch {
      setLoadingPreview(false)
      toast.error(
        t('artifacts.casLibrary.previewLoadFailed', 'Could not load deliverable preview.')
      )
    }
  }

  const handleReveal = (): void => {
    void revealInFileManager(item.resolvedPath, LOCAL_EXECUTION_HOST_ID)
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

  const shortHash = item.sha256.slice(0, 10)
  const draftCount = item.collapsedDrafts.length

  return (
    <div
      data-cas-deliverable-sha={item.sha256}
      className="overflow-hidden rounded-xl border border-border bg-card/50"
    >
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60">
          <FileTypeIcon filePath={item.fileName} className="size-4 shrink-0" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              {shortHash}
            </span>
            {draftCount > 0 ? (
              <button
                type="button"
                onClick={() => setShowDrafts((prev) => !prev)}
                className="shrink-0 cursor-pointer rounded bg-muted/80 px-1.5 py-0.5 text-2xs text-muted-foreground hover:text-foreground"
              >
                {t('artifacts.casLibrary.collapsedDraftsBadge', '{{count}} earlier drafts', {
                  count: draftCount
                })}
              </button>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {item.summary ?? `${item.mimeKind} · ${formatBytesOneDecimal(item.sizeBytes)}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t(
              'components.native-chat.deliverableArtifact.showInFolder',
              'Show in folder'
            )}
            onClick={handleReveal}
          >
            <FolderOpen className="size-3.5" aria-hidden />
          </Button>
          {item.previewable ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-expanded={expanded}
              aria-label={
                expanded
                  ? t(
                      'components.native-chat.deliverableArtifact.collapsePreview',
                      'Collapse preview'
                    )
                  : t('components.native-chat.deliverableArtifact.expandPreview', 'Quick preview')
              }
              onClick={() => void handleTogglePreview()}
            >
              {expanded ? (
                <ChevronUp className="size-3.5" aria-hidden />
              ) : (
                <ChevronDown className="size-3.5" aria-hidden />
              )}
            </Button>
          ) : null}
        </div>
      </div>

      {showDrafts && draftCount > 0 ? (
        <div className="border-t border-border/60 bg-muted/20 px-3 py-2 text-xs">
          <p className="mb-1 text-2xs font-medium text-muted-foreground">
            {t('artifacts.casLibrary.collapsedDraftsHeading', 'Collapsed intermediate drafts')}
          </p>
          <div className="space-y-1">
            {item.collapsedDrafts.map((draft) => (
              <div
                key={`${draft.sha256}:${draft.fileName}`}
                className="flex items-center justify-between gap-2 text-2xs text-muted-foreground"
              >
                <span className="truncate">{draft.fileName}</span>
                <span className="shrink-0 font-mono">
                  {draft.sha256.slice(0, 8)} · {formatBytesOneDecimal(draft.sizeBytes)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {expanded && item.previewable ? (
        <CasDeliverablePreviewPanel
          item={item}
          loadingPreview={loadingPreview}
          preview={preview}
          showRawSource={showRawSource}
          onToggleRawSource={() => setShowRawSource((prev) => !prev)}
          onCopy={handleCopy}
        />
      ) : null}
    </div>
  )
}

/** Deduplicated SHA-256 CAS Deliverable Library (`/library`). */
export function ArtifactLibraryDedupeView(): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<CasDeliverableItemView[]>([])
  const [totalUniqueHashes, setTotalUniqueHashes] = useState(0)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async (searchText: string) => {
    setLoading(true)
    try {
      const response = await listCasDeliverablesClient({
        query: searchText.trim() || undefined,
        limit: 200
      })
      setItems(response.items)
      setTotalUniqueHashes(response.totalUniqueHashes)
      setLoading(false)
    } catch {
      setItems([])
      setTotalUniqueHashes(0)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(query)
  }, [load, query])

  return (
    <div data-artifact-library-dedupe="" className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            density="compact"
            inset="leadingIcon"
            placeholder={t(
              'artifacts.casLibrary.searchPlaceholder',
              'Filter verified deliverables by name or SHA-256…'
            )}
            aria-label={t('artifacts.casLibrary.searchAria', 'Filter verified deliverables')}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={loading}
          onClick={() => void load(query)}
        >
          <RefreshCw className="mr-1 size-3" aria-hidden />
          {t('artifacts.casLibrary.refresh', 'Refresh')}
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        {t(
          'artifacts.casLibrary.summaryLine',
          'Showing {{shown}} deduplicated deliverables ({{hashes}} unique SHA-256 hashes stored independently of ephemeral chats).',
          { shown: items.length, hashes: totalUniqueHashes }
        )}
      </p>

      {loading && items.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {t('artifacts.casLibrary.loading', 'Loading verified deliverables…')}
        </p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-border bg-card/40 px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">
            {t('artifacts.casLibrary.emptyTitle', 'No verified deliverables yet')}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              'artifacts.casLibrary.emptyDescription',
              'Deliverables that pass Step 1 verification are persisted here by SHA-256 and remain available even after ephemeral cron sessions close.'
            )}
          </p>
        </div>
      ) : (
        <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
          {items.map((item) => (
            <CasDeliverableRow key={`${item.sha256}:${item.fileName}`} item={item} />
          ))}
        </div>
      )}
    </div>
  )
}
