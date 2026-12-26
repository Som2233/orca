// Inline document pills for `[Title](artifact:<file>)` links in chat prose.
// Only validated deliverable paths become interactive pills; invalid `artifact:` targets degrade to inert text.

import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent, MouseEvent } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { toast } from 'sonner'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { translate } from '@/i18n/i18n'
import {
  isDeliverableArtifactHref,
  isSafeDeliverableArtifactPath,
  parseDeliverableArtifactHref
} from '../../../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import { readDeliverableArtifact } from '../media/artifacts/native-chat-deliverable-artifact-client'
import { openDeliverableArtifactInRightSplit } from '../media/artifacts/native-chat-deliverable-artifact-open'
import { createNativeChatItemLinkExtension } from './native-chat-markdown-item-links'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'

const ARTIFACT_LINK_PROPERTY = 'dataOrcaArtifactLink'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markArtifactLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    if (child.type === 'link' && isDeliverableArtifactHref(child.url)) {
      const safeFile = parseDeliverableArtifactHref(child.url)
      // Invalid artifact: targets become inert spans so custom protocols never become clickable links.
      child.data = {
        hName: 'span',
        hProperties: safeFile ? { [ARTIFACT_LINK_PROPERTY]: safeFile } : {}
      }
      continue
    }
    markArtifactLinks(child)
  }
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Inline document pills; delegates non-artifact spans to `span`. */
export function createNativeChatArtifactLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'

  function ArtifactPill({
    file,
    children
  }: {
    file: string
    children: React.ReactNode
  }): React.JSX.Element {
    const owner = useNativeChatVisualOwner()
    if (!owner) {
      return <span>{children}</span>
    }
    const open = (): void => {
      void readDeliverableArtifact(
        { target: owner.target, sessionId: owner.sessionId, file },
        { includePreview: false }
      ).then((outcome) => {
        if (!outcome.ok) {
          toast.error(
            translate(
              'components.native-chat.deliverableArtifact.unavailable',
              'Artifact file unavailable'
            )
          )
          return
        }
        return openDeliverableArtifactInRightSplit(owner, outcome.artifact)
      })
    }
    return (
      <span
        role="button"
        tabIndex={0}
        data-orca-artifact-pill={file}
        title={file}
        onClick={(event: MouseEvent<HTMLSpanElement>) => {
          event.stopPropagation()
          open()
        }}
        onKeyDown={(event: KeyboardEvent<HTMLSpanElement>) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            open()
          }
        }}
        className="inline-flex cursor-pointer items-baseline gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 align-baseline text-xs font-medium text-foreground transition-colors hover:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <FileTypeIcon filePath={file} className="size-3 shrink-0 self-center" />
        <span className="truncate">{children}</span>
      </span>
    )
  }

  function ArtifactLinkSpan({
    node: _node,
    'data-orca-artifact-link': file,
    ...props
  }: SpanProps & { 'data-orca-artifact-link'?: string }): React.JSX.Element {
    if (typeof file === 'string' && isSafeDeliverableArtifactPath(file)) {
      return <ArtifactPill file={file}>{props.children}</ArtifactPill>
    }
    return <Span {...props} />
  }

  return {
    remarkPlugins: [() => markArtifactLinks],
    sanitizeAttributes: { span: [ARTIFACT_LINK_PROPERTY] },
    components: { span: ArtifactLinkSpan }
  }
}

/** Compose artifact document pills and bot item links into one span-extension layer. */
export function createNativeChatArtifactAndItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const artifacts = createNativeChatArtifactLinkExtension(span)
  const items = createNativeChatItemLinkExtension(artifacts.components.span)
  return {
    remarkPlugins: [...artifacts.remarkPlugins, ...items.remarkPlugins],
    sanitizeAttributes: {
      span: [...(artifacts.sanitizeAttributes.span ?? []), ...(items.sanitizeAttributes.span ?? [])]
    },
    components: items.components
  }
}
