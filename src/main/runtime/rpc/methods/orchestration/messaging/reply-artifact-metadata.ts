// Filename sanitization and Markdown H1/paragraph metadata extraction for reply deliverable artifacts.

import {
  NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH
} from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { deliverableArtifactExtension } from '../../../../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

const WINDOWS_DEVICE_STEM =
  /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00B9\u00B2\u00B3]|lpt[0-9\u00B9\u00B2\u00B3]) *(?:[.:]|$)/i
const MAX_SANITIZED_STEM_CHARS = 96
const LEADING_SAFE_CHAR = /^[\p{L}\p{N}_]/u

export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export function clipArtifactText(value: string, maxChars: number): string {
  const chars = Array.from(value.trim())
  return chars.length <= maxChars ? chars.join('') : `${chars.slice(0, maxChars - 1).join('')}…`
}

function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return normalized
  }
  const closingIndex = normalized.indexOf('\n---\n', 4)
  return closingIndex === -1 ? normalized : normalized.slice(closingIndex + 5)
}

/** Extract default title (first H1) and summary (first body paragraph) from a markdown prefix. */
export function extractMarkdownArtifactMetadata(markdown: string): {
  title?: string
  summary?: string
} {
  const lines = stripFrontmatter(markdown).split('\n')
  let title: string | undefined
  let inFence = false
  const paragraphLines: string[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      if (paragraphLines.length > 0) {
        break
      }
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    if (trimmed.length === 0) {
      if (paragraphLines.length > 0) {
        break
      }
      continue
    }
    const h1Match = /^#\s+(.+)$/.exec(trimmed)
    if (h1Match) {
      if (!title) {
        const cleaned = h1Match[1]!.replace(/\s+#+\s*$/, '').trim()
        if (cleaned) {
          title = clipArtifactText(cleaned, NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH)
        }
      }
      if (paragraphLines.length > 0) {
        break
      }
      continue
    }
    if (/^#{2,6}\s+/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
      if (paragraphLines.length > 0) {
        break
      }
      continue
    }
    paragraphLines.push(trimmed)
  }

  const rawSummary = paragraphLines.join(' ').replace(/\s+/g, ' ').trim()
  const summary = rawSummary
    ? clipArtifactText(rawSummary, NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH)
    : undefined
  return {
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {})
  }
}

/** Sanitize an artifact filename stem and preserve its validated extension. */
export function sanitizeDeliverableFileName(rawName: string): { stem: string; extension: string } {
  const extension = deliverableArtifactExtension(rawName)
  if (!extension) {
    throw new OrchestrationError(
      'invalid_argument',
      `Unsupported deliverable artifact file type for "${rawName}".`
    )
  }
  const rawStem = rawName.slice(0, rawName.length - extension.length)
  let stem = rawStem
    .replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[. -]+|[. -]+$/g, '')
    .replace(/^\p{M}+/gu, '')
    .replace(/^[. -]+|[. -]+$/g, '')
  const rawFirstSegment = (rawStem.split('.')[0] ?? '').trimEnd()
  const firstSegment = (stem.split('.')[0] ?? '').trimEnd()
  if (
    !stem ||
    !LEADING_SAFE_CHAR.test(stem) ||
    WINDOWS_DEVICE_STEM.test(rawFirstSegment) ||
    WINDOWS_DEVICE_STEM.test(rawStem.trimEnd()) ||
    WINDOWS_DEVICE_STEM.test(firstSegment) ||
    WINDOWS_DEVICE_STEM.test(stem.trimEnd())
  ) {
    stem = stem ? `artifact-${stem}` : 'artifact'
  }
  const stemChars = Array.from(stem)
  if (stemChars.length > MAX_SANITIZED_STEM_CHARS) {
    stem = stemChars
      .slice(0, MAX_SANITIZED_STEM_CHARS)
      .join('')
      .replace(/[. -]+$/, '')
  }
  if (!stem) {
    stem = 'artifact'
  }
  return { stem, extension }
}
