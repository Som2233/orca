import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { ChevronDown, ChevronUp, Copy, FolderOpen, PanelRightOpen } from 'lucide-react'
import { toast } from 'sonner'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatBytesOneDecimal } from '../../../../../../shared/text/format-bytes'
import type { DeliverableArtifactMimeKind } from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { deliverableArtifactBasename } from '../../../../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import type { NativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import { readDeliverableArtifact } from './native-chat-deliverable-artifact-client'
import {
  canRevealDeliverableArtifactInFolder,
  openDeliverableArtifactInRightSplit,
  revealDeliverableArtifactInFolder
} from './native-chat-deliverable-artifact-open'
import {
  deliverableArtifactIdentityKey,
  useNativeChatDeliverableArtifact
} from './use-native-chat-deliverable-artifact'

function mimeKindLabel(kind: DeliverableArtifactMimeKind, t: Translate): string {
  switch (kind) {
    case 'markdown':
      return t('components.native-chat.deliverableArtifact.kind.markdown', 'Markdown')
    case 'text':
      return t('components.native-chat.deliverableArtifact.kind.text', 'Text')
    case 'html':
      return t('components.native-chat.deliverableArtifact.kind.html', 'HTML')
    case 'pdf':
      return t('components.native-chat.deliverableArtifact.kind.pdf', 'PDF')
    case 'json':
      return t('components.native-chat.deliverableArtifact.kind.json', 'JSON')
    case 'csv':
      return t('components.native-chat.deliverableArtifact.kind.csv', 'CSV')
    case 'yaml':
      return t('components.native-chat.deliverableArtifact.kind.yaml', 'YAML')
    case 'image':
      return t('components.native-chat.deliverableArtifact.kind.image', 'Image')
  }
}

type NativeChatDeliverableArtifactCardProps = {
  owner: NativeChatVisualOwner
  file: string
  title?: string | null
  summary?: string | null
  source?: string | null
  compact?: boolean
}

export function NativeChatDeliverableArtifactCard(
  props: NativeChatDeliverableArtifactCardProps
): React.JSX.Element {
  const identityKey = deliverableArtifactIdentityKey({
    target: props.owner.target,
    sessionId: props.owner.sessionId,
    file: props.file
  })
  return <NativeChatDeliverableArtifactCardBody key={identityKey} {...props} />
}

function NativeChatDeliverableArtifactCardBody({
  owner,
  file,
  title,
  summary,
  source,
  compact = false
}: NativeChatDeliverableArtifactCardProps): React.JSX.Element {
  const t = useTranslate()
  const { identityKey, state, setReadyArtifact } = useNativeChatDeliverableArtifact({
    target: owner.target,
    sessionId: owner.sessionId,
    file
  })
  const [previewUi, setPreviewUi] = useState<{
    identityKey: string
    expanded: boolean
    loadingPreview: boolean
  }>({ identityKey, expanded: false, loadingPreview: false })
  const expanded = previewUi.identityKey === identityKey ? previewUi.expanded : false
  const loadingPreview = previewUi.identityKey === identityKey ? previewUi.loadingPreview : false
  const previewAbortRef = useRef<AbortController | null>(null)
  const activeIdentityRef = useRef<string | null>(identityKey)

  useEffect(() => {
    activeIdentityRef.current = identityKey
    return () => {
      if (activeIdentityRef.current === identityKey) {
        activeIdentityRef.current = null
      }
      previewAbortRef.current?.abort()
      previewAbortRef.current = null
    }
  }, [identityKey])

  const displayTitle = title?.trim() || deliverableArtifactBasename(file)
  const canReveal = canRevealDeliverableArtifactInFolder(owner)

  if (state.status === 'unavailable') {
    return (
      <div
        data-deliverable-artifact-card="unavailable"
        className={cn(
          'flex items-center gap-2.5 rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-muted-foreground',
          compact ? 'my-1.5' : 'my-2.5 last:mb-0'
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/40">
          <FileTypeIcon filePath={file} className="size-4 opacity-60" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-medium text-muted-foreground">
              {displayTitle}
            </span>
            {source ? (
              <span className="shrink-0 rounded bg-muted px-1.5 py-px text-3xs text-muted-foreground">
                {t('components.native-chat.deliverableArtifact.fromSource', 'From {{source}}', {
                  source
                })}
              </span>
            ) : null}
          </div>
          <p className="truncate text-2xs text-chat-foreground-faint">
            {t(
              'components.native-chat.deliverableArtifact.unavailable',
              'Artifact file unavailable'
            )}
          </p>
        </div>
      </div>
    )
  }

  if (state.status === 'loading') {
    return (
      <div
        role="status"
        aria-label={t(
          'components.native-chat.deliverableArtifact.loading',
          'Loading deliverable artifact'
        )}
        className={cn(
          'flex items-center gap-2.5 rounded-xl border border-border/60 bg-card/30 px-3 py-2',
          compact ? 'my-1.5' : 'my-2.5 last:mb-0'
        )}
      >
        <span className="size-8 shrink-0 animate-pulse rounded-lg bg-muted/50" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="h-3 w-40 animate-pulse rounded bg-muted/50" />
          <div className="h-2.5 w-24 animate-pulse rounded bg-muted/40" />
        </div>
      </div>
    )
  }

  const { artifact } = state
  const fallbackSubtitle = `${mimeKindLabel(artifact.mimeKind, t)} · ${formatBytesOneDecimal(artifact.sizeBytes)}`
  const subtitle = summary?.trim() || fallbackSubtitle
  const revealTooltip = canReveal
    ? t('components.native-chat.deliverableArtifact.showInFolder', 'Show in folder')
    : t(
        'components.native-chat.deliverableArtifact.revealUnsupported',
        'Show in folder is only available on local desktop.'
      )
  const previewToggleLabel = expanded
    ? t('components.native-chat.deliverableArtifact.collapsePreview', 'Collapse preview')
    : t('components.native-chat.deliverableArtifact.expandPreview', 'Quick preview')

  const handleOpenRightSplit = (): void => {
    void openDeliverableArtifactInRightSplit(owner, artifact)
  }

  const handleRevealClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (!canReveal) {
      return
    }
    void revealDeliverableArtifactInFolder(owner, artifact.resolvedPath)
  }

  const handleTogglePreview = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (expanded) {
      previewAbortRef.current?.abort()
      previewAbortRef.current = null
      setPreviewUi({ identityKey, expanded: false, loadingPreview: false })
      return
    }
    if (artifact.previewText !== undefined) {
      setPreviewUi({ identityKey, expanded: true, loadingPreview: false })
      return
    }
    if (loadingPreview) {
      setPreviewUi({ identityKey, expanded: true, loadingPreview: true })
      return
    }
    previewAbortRef.current?.abort()
    const abort = new AbortController()
    previewAbortRef.current = abort
    const requestIdentityKey = identityKey
    setPreviewUi({ identityKey: requestIdentityKey, expanded: true, loadingPreview: true })
    void readDeliverableArtifact(
      { target: owner.target, sessionId: owner.sessionId, file },
      { includePreview: true, signal: abort.signal }
    )
      .then((outcome) => {
        if (abort.signal.aborted || activeIdentityRef.current !== requestIdentityKey) {
          return
        }
        if (outcome.ok) {
          setReadyArtifact(outcome.artifact, requestIdentityKey)
        }
      })
      .finally(() => {
        if (previewAbortRef.current === abort) {
          previewAbortRef.current = null
        }
        if (!abort.signal.aborted && activeIdentityRef.current === requestIdentityKey) {
          setPreviewUi((current) =>
            current.identityKey === requestIdentityKey
              ? { ...current, loadingPreview: false }
              : current
          )
        }
      })
  }

  const handleCopyText = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    const text = artifact.previewText
    if (text === undefined) {
      return
    }
    const successMessage = artifact.truncated
      ? t(
          'components.native-chat.deliverableArtifact.copiedPreview',
          'Preview excerpt copied to clipboard'
        )
      : t('components.native-chat.deliverableArtifact.copied', 'Copied text to clipboard')
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success(successMessage))
      .catch(() =>
        toast.error(
          t('components.native-chat.deliverableArtifact.copyFailed', 'Could not copy text')
        )
      )
  }

  return (
    <div
      data-deliverable-artifact-card="ready"
      className={cn(
        'overflow-hidden rounded-xl border border-border/70 bg-card/40 transition-colors',
        compact ? 'my-1.5' : 'my-2.5 last:mb-0'
      )}
    >
      <div className="flex items-center gap-1 pr-2">
        <button
          type="button"
          aria-label={t(
            'components.native-chat.deliverableArtifact.openCardAria',
            'Open {{title}} in right split pane',
            { title: displayTitle }
          )}
          onClick={handleOpenRightSplit}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/50">
            <FileTypeIcon filePath={file} className="size-4 shrink-0" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-xs font-medium text-foreground">{displayTitle}</span>
              {source ? (
                <span className="shrink-0 rounded bg-muted/80 px-1.5 py-px text-3xs font-medium text-muted-foreground">
                  {t('components.native-chat.deliverableArtifact.fromSource', 'From {{source}}', {
                    source
                  })}
                </span>
              ) : null}
            </span>
            <span className="block truncate text-2xs text-muted-foreground">{subtitle}</span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  disabled={!canReveal}
                  aria-label={revealTooltip}
                  onClick={handleRevealClick}
                >
                  <FolderOpen className="size-3.5" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {revealTooltip}
            </TooltipContent>
          </Tooltip>
          {artifact.previewable ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-expanded={expanded}
                  aria-label={previewToggleLabel}
                  onClick={handleTogglePreview}
                >
                  {expanded ? (
                    <ChevronUp className="size-3.5" />
                  ) : (
                    <ChevronDown className="size-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {previewToggleLabel}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {expanded && artifact.previewable ? (
        <div
          data-deliverable-artifact-preview
          className="border-t border-border/60 bg-muted/20 px-3 py-2.5"
        >
          {loadingPreview && artifact.previewText === undefined ? (
            <p className="text-xs text-muted-foreground">
              {t('components.native-chat.deliverableArtifact.loadingPreview', 'Loading preview…')}
            </p>
          ) : artifact.previewText !== undefined ? (
            <>
              <div className="scrollbar-sleek max-h-72 overflow-y-auto pr-1 text-xs leading-relaxed">
                {artifact.mimeKind === 'markdown' ? (
                  <CommentMarkdown
                    content={artifact.previewText}
                    variant="document"
                    renderMermaid={false}
                    unknownHtmlAsText
                    singleTildeStrikethrough={false}
                  />
                ) : (
                  <pre className="whitespace-pre-wrap break-words font-mono text-chat-code text-chat-foreground">
                    {artifact.previewText}
                  </pre>
                )}
              </div>
              {artifact.truncated ? (
                <p className="mt-2 text-2xs text-muted-foreground">
                  {t(
                    'components.native-chat.deliverableArtifact.previewTruncated',
                    'Preview truncated at 512 KB. Open in right split to read the full document.'
                  )}
                </p>
              ) : null}
              <div className="mt-2.5 flex items-center justify-end gap-1.5 border-t border-border/50 pt-2">
                <Button type="button" variant="ghost" size="xs" onClick={handleCopyText}>
                  <Copy className="mr-1 size-3" />
                  {artifact.truncated
                    ? t('components.native-chat.deliverableArtifact.copyPreview', 'Copy preview')
                    : t(
                        'components.native-chat.deliverableArtifact.copyFullText',
                        'Copy full text'
                      )}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={(event) => {
                    event.stopPropagation()
                    handleOpenRightSplit()
                  }}
                >
                  <PanelRightOpen className="mr-1 size-3" />
                  {t(
                    'components.native-chat.deliverableArtifact.openInRightSplit',
                    'Open in right split'
                  )}
                </Button>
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
      ) : null}
    </div>
  )
}
