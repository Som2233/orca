import {
  NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
  NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE,
  NATIVE_CHAT_WEBHOOK_DIRECTIVE_MARKER,
  parseNativeChatVisualDirectiveLine,
  withLegacyNativeChatIdeasAsList,
  type NativeChatVisualDirective
} from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import {
  NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER,
  NATIVE_CHAT_ARTIFACT_MAX_PER_MESSAGE,
  type NativeChatDeliverableArtifactDirective
} from '../../../../../src/shared/native-chat/artifacts/deliverable-artifact-types'
import { parseNativeChatDeliverableArtifactDirectiveLine } from '../../../../../src/shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import {
  nativeChatBotDirectiveCardOf,
  type NativeChatDirectiveBotCard
} from '../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { mobileMarkdownCodeLines } from '../parsing/mobile-markdown-code-lines'
// Private-use delimiters, as the preview normalizer's own code placeholders use.
const PLACEHOLDER_PREFIX = '\uE000ORCA_VISUAL_'
const PLACEHOLDER = /^\uE000ORCA_VISUAL_(\d+)\uE000$/
const CARD_PREFIX = '\uE000ORCA_CARD_'
const CARD_PLACEHOLDER = /^\uE000ORCA_CARD_(\d+)\uE000$/
const ARTIFACT_PREFIX = '\uE000ORCA_ARTIFACT_'
const ARTIFACT_PLACEHOLDER = /^\uE000ORCA_ARTIFACT_(\d+)\uE000$/

export type MobileMarkdownVisualLines = {
  /** The content with each recognized directive line replaced by a placeholder line. */
  text: string
  directives: NativeChatVisualDirective[]
  /** The bot cards its lines name (a webhook card), each its own placeholder block. */
  cards: NativeChatDirectiveBotCard[]
  /** Deliverable artifact directives extracted from top-level reply lines. */
  artifacts: NativeChatDeliverableArtifactDirective[]
}

function placeholderFor(index: number): string {
  return `${PLACEHOLDER_PREFIX}${index}\uE000`
}

// Extract assistant directives before parser decodes entities/tags and rewrites titles; only non-code top-level marker lines count.
export function protectMobileMarkdownVisualLines(
  raw: string,
  includeVisuals = true
): MobileMarkdownVisualLines {
  const content = withLegacyNativeChatIdeasAsList(raw)
  const markers = includeVisuals
    ? [
        NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
        NATIVE_CHAT_WEBHOOK_DIRECTIVE_MARKER,
        NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER
      ]
    : [NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER]
  // Text that already spells a placeholder would alias a real one; it renders no directives at all.
  if (
    content.includes(PLACEHOLDER_PREFIX) ||
    content.includes(CARD_PREFIX) ||
    content.includes(ARTIFACT_PREFIX) ||
    !markers.some((marker) => content.includes(marker))
  ) {
    return { text: content, directives: [], cards: [], artifacts: [] }
  }
  const normalized = content.replace(/\r\n?/g, '\n')
  const code = mobileMarkdownCodeLines(normalized)
  const directives: NativeChatVisualDirective[] = []
  const cards: NativeChatDirectiveBotCard[] = []
  const artifacts: NativeChatDeliverableArtifactDirective[] = []
  const next = normalized.split('\n').map((line, index) => {
    if (code.has(index)) {
      return line
    }
    const artifact = parseNativeChatDeliverableArtifactDirectiveLine(line)
    if (artifact) {
      if (artifacts.length >= NATIVE_CHAT_ARTIFACT_MAX_PER_MESSAGE) {
        return ''
      }
      artifacts.push(artifact)
      return `\n${ARTIFACT_PREFIX}${artifacts.length - 1}\uE000\n`
    }
    if (!includeVisuals) {
      return line
    }
    const card = nativeChatBotDirectiveCardOf(line)
    if (card) {
      if (cards.length >= NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE) {
        return line
      }
      cards.push(card)
      return `\n${CARD_PREFIX}${cards.length - 1}\uE000\n`
    }
    if (directives.length >= NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE) {
      return line
    }
    const directive = parseNativeChatVisualDirectiveLine(line)
    if (!directive) {
      return line
    }
    directives.push(directive)
    // Blank lines around it make the directive its own block, splitting any paragraph it was in.
    return `\n${placeholderFor(directives.length - 1)}\n`
  })
  return { text: next.join('\n'), directives, cards, artifacts }
}

/** The directive index a parsed line stands for, or null for any other line. */
export function mobileMarkdownVisualPlaceholderIndex(line: string, count: number): number | null {
  const match = PLACEHOLDER.exec(line.trim())
  if (!match) {
    return null
  }
  const index = Number(match[1])
  return index < count ? index : null
}

/** The card index a parsed line stands for, or null for any other line. */
export function mobileMarkdownCardPlaceholderIndex(line: string, count: number): number | null {
  const match = CARD_PLACEHOLDER.exec(line.trim())
  if (!match) {
    return null
  }
  const index = Number(match[1])
  return index < count ? index : null
}

/** The deliverable artifact index a parsed line stands for, or null for any other line. */
export function mobileMarkdownArtifactPlaceholderIndex(line: string, count: number): number | null {
  const match = ARTIFACT_PLACEHOLDER.exec(line.trim())
  if (!match) {
    return null
  }
  const index = Number(match[1])
  return index < count ? index : null
}
