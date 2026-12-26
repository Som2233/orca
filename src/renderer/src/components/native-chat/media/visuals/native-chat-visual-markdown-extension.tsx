import { useMemo, useState, type ComponentPropsWithoutRef } from 'react'
import type { ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH,
  NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
  isNativeChatVisualFileName
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER,
  NATIVE_CHAT_ARTIFACT_SOURCE_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH
} from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { isSafeDeliverableArtifactPath } from '../../../../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import { WEBHOOK_HOOK_ID_PATTERN } from '../../../../../../shared/connector-webhook-contract'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'
import { NativeChatDeliverableArtifactCard } from '../artifacts/NativeChatDeliverableArtifactCard'
import { NativeChatWebhookCard } from '../../NativeChatWebhookCard'
import type { NativeChatVisualOwner } from './native-chat-visual-owner'
import { useNativeChatVisualOwner } from './native-chat-visual-owner'
import {
  NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES,
  nativeChatVisualRemarkPlugins
} from './native-chat-visual-markdown-syntax'

type DivProps = ComponentPropsWithoutRef<'div'> & ExtraProps

function placeholderAttributes(props: DivProps): {
  nonce: unknown
  file: unknown
  title: unknown
  hook: unknown
  artifactFile: unknown
  artifactTitle: unknown
  artifactSummary: unknown
  artifactSource: unknown
} {
  return {
    nonce: 'data-orca-visual' in props ? props['data-orca-visual'] : undefined,
    file: 'data-orca-visual-file' in props ? props['data-orca-visual-file'] : undefined,
    title: 'data-orca-visual-title' in props ? props['data-orca-visual-title'] : undefined,
    hook: 'data-orca-visual-hook' in props ? props['data-orca-visual-hook'] : undefined,
    artifactFile: 'data-orca-artifact-file' in props ? props['data-orca-artifact-file'] : undefined,
    artifactTitle:
      'data-orca-artifact-title' in props ? props['data-orca-artifact-title'] : undefined,
    artifactSummary:
      'data-orca-artifact-summary' in props ? props['data-orca-artifact-summary'] : undefined,
    artifactSource:
      'data-orca-artifact-source' in props ? props['data-orca-artifact-source'] : undefined
  }
}

function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function createVisualExtension(
  owner: NativeChatVisualOwner,
  nonce: string
): CommentMarkdownExtension {
  function VisualPlaceholder({ node: _node, ...props }: DivProps): React.JSX.Element {
    const {
      nonce: placeholderNonce,
      file,
      title,
      hook,
      artifactFile,
      artifactTitle,
      artifactSummary,
      artifactSource
    } = placeholderAttributes(props)
    // Only the parser's own placeholders carry this message's nonce; the fields are re-checked anyway.
    if (
      placeholderNonce === nonce &&
      typeof hook === 'string' &&
      WEBHOOK_HOOK_ID_PATTERN.test(hook)
    ) {
      return <NativeChatWebhookCard owner={owner} hookId={hook} />
    }
    if (
      placeholderNonce === nonce &&
      typeof artifactFile === 'string' &&
      isSafeDeliverableArtifactPath(artifactFile) &&
      (artifactTitle === undefined ||
        (typeof artifactTitle === 'string' &&
          artifactTitle.length <= NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH)) &&
      (artifactSummary === undefined ||
        (typeof artifactSummary === 'string' &&
          artifactSummary.length <= NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH)) &&
      (artifactSource === undefined ||
        (typeof artifactSource === 'string' &&
          artifactSource.length <= NATIVE_CHAT_ARTIFACT_SOURCE_MAX_LENGTH))
    ) {
      return (
        <NativeChatDeliverableArtifactCard
          owner={owner}
          file={artifactFile}
          title={
            typeof artifactTitle === 'string' && artifactTitle.length > 0 ? artifactTitle : null
          }
          summary={
            typeof artifactSummary === 'string' && artifactSummary.length > 0
              ? artifactSummary
              : null
          }
          source={
            typeof artifactSource === 'string' && artifactSource.length > 0 ? artifactSource : null
          }
        />
      )
    }
    if (
      placeholderNonce !== nonce ||
      typeof file !== 'string' ||
      !isNativeChatVisualFileName(file) ||
      (title !== undefined &&
        (typeof title !== 'string' || title.length > NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH))
    ) {
      return <div {...props} />
    }
    return (
      <NativeChatInlineVisual
        owner={owner}
        file={file}
        title={typeof title === 'string' && title.length > 0 ? title : null}
      />
    )
  }
  return {
    remarkPlugins: nativeChatVisualRemarkPlugins(nonce),
    extraFlowSyntaxMarkers: [
      NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
      NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER
    ],
    sanitizeAttributes: { div: [...NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES] },
    components: { div: VisualPlaceholder }
  }
}

/** Keep the structured message’s extension stable so streaming preserves its mounted visual frame. */
export function useNativeChatVisualMarkdownExtension(
  messageId: string | undefined
): CommentMarkdownExtension | undefined {
  const owner = useNativeChatVisualOwner()
  const [nonce] = useState(newNonce)
  return useMemo(
    () => (owner && messageId ? createVisualExtension(owner, nonce) : undefined),
    [messageId, nonce, owner]
  )
}
