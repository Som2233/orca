// Shared desktop/web/mobile grammar for deliverable artifact cards (::orca-artifact{...})
// and inline document pills ([Title](artifact:<file>)).

import {
  DELIVERABLE_ARTIFACT_ALLOWED_EXTENSIONS,
  DELIVERABLE_ARTIFACT_TEXT_PREVIEW_EXTENSIONS,
  NATIVE_CHAT_ARTIFACT_BASENAME_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER,
  NATIVE_CHAT_ARTIFACT_DIRECTIVE_MAX_LINE_LENGTH,
  NATIVE_CHAT_ARTIFACT_FILE_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_HREF_PREFIX,
  NATIVE_CHAT_ARTIFACT_SOURCE_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH,
  NATIVE_CHAT_DELIVERABLES_SUBDIR,
  type DeliverableArtifactExtension,
  type DeliverableArtifactMimeKind,
  type NativeChatDeliverableArtifactDirective
} from './deliverable-artifact-types'

const ALLOWED_EXTENSION_MAP = new Map<string, DeliverableArtifactExtension>(
  DELIVERABLE_ARTIFACT_ALLOWED_EXTENSIONS.map((ext) => [ext, ext])
)
const TEXT_PREVIEW_EXTENSION_SET = new Set<string>(DELIVERABLE_ARTIFACT_TEXT_PREVIEW_EXTENSIONS)

// Matches src/main/filesystem/windows-entry-name.ts: reserved device names survive extensions and trailing spaces before dots.
const WINDOWS_DEVICE_BASE_NAME =
  /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00B9\u00B2\u00B3]|lpt[0-9\u00B9\u00B2\u00B3]) *(?:[.:]|$)/i

// Unicode Bidi control characters that can spoof displayed titles, summaries, or source labels.
const BIDI_CONTROL_PATTERN = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/

// Unicode letters/marks/digits plus safe filename punctuation; excludes separators, controls, format chars, and shell-reserved symbols.
const SAFE_BASENAME_PATTERN = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N} ._-]*$/u
const ATTRIBUTE_PATTERN = /^([a-z]+)="([^"]*)"/
const LINE_SPACE = /^[ \t]*/
const ENCODED_FORBIDDEN_SEGMENT = /%(?:00|2f|5c)/i
const INLINE_ARTIFACT_LINK_PATTERN = /\[([^\]]+)\]\((artifact:[^)\s]+)\)/gi

function hasControlOrBackslash(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f || code === 0x5c) {
      return true
    }
  }
  return false
}

function hasUnsafeAttributeChars(value: string): boolean {
  return hasControlOrBackslash(value) || BIDI_CONTROL_PATTERN.test(value)
}

export function deliverableArtifactExtension(
  filePath: string
): DeliverableArtifactExtension | null {
  const slashIndex = filePath.lastIndexOf('/')
  const name = slashIndex === -1 ? filePath : filePath.slice(slashIndex + 1)
  const dotIndex = name.lastIndexOf('.')
  if (dotIndex <= 0) {
    return null
  }
  const ext = name.slice(dotIndex).toLowerCase()
  return ALLOWED_EXTENSION_MAP.get(ext) ?? null
}

export function isTextPreviewableDeliverableArtifact(filePath: string): boolean {
  const ext = deliverableArtifactExtension(filePath)
  return ext !== null && TEXT_PREVIEW_EXTENSION_SET.has(ext)
}

export function deliverableArtifactMimeKind(
  extension: DeliverableArtifactExtension
): DeliverableArtifactMimeKind {
  switch (extension) {
    case '.md':
    case '.markdown':
      return 'markdown'
    case '.txt':
      return 'text'
    case '.html':
    case '.htm':
      return 'html'
    case '.pdf':
      return 'pdf'
    case '.json':
      return 'json'
    case '.csv':
      return 'csv'
    case '.yaml':
    case '.yml':
      return 'yaml'
    case '.png':
    case '.jpg':
    case '.jpeg':
    case '.webp':
    case '.svg':
      return 'image'
  }
}

export function deliverableArtifactBasename(filePath: string): string {
  const slashIndex = filePath.lastIndexOf('/')
  return slashIndex === -1 ? filePath : filePath.slice(slashIndex + 1)
}

function isSafeDeliverableBasename(name: string): boolean {
  if (
    name.length === 0 ||
    name.length > NATIVE_CHAT_ARTIFACT_BASENAME_MAX_LENGTH ||
    name === '.' ||
    name === '..' ||
    name.includes('..') ||
    name.endsWith('.') ||
    name.endsWith(' ') ||
    hasControlOrBackslash(name) ||
    !SAFE_BASENAME_PATTERN.test(name)
  ) {
    return false
  }
  const ext = deliverableArtifactExtension(name)
  if (!ext) {
    return false
  }
  if (WINDOWS_DEVICE_BASE_NAME.test(name)) {
    return false
  }
  const firstDot = name.indexOf('.')
  const lastDot = name.lastIndexOf('.')
  const firstStem = (firstDot === -1 ? name : name.slice(0, firstDot)).trimEnd()
  const fullStem = (lastDot === -1 ? name : name.slice(0, lastDot)).trimEnd()
  return !WINDOWS_DEVICE_BASE_NAME.test(firstStem) && !WINDOWS_DEVICE_BASE_NAME.test(fullStem)
}

/** Allow only a root scratch file (`report.md`) or single-level `deliverables/<basename>`. */
export function isSafeDeliverableArtifactPath(value: string): boolean {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > NATIVE_CHAT_ARTIFACT_FILE_MAX_LENGTH ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    /^[A-Za-z]:/.test(value) ||
    hasControlOrBackslash(value)
  ) {
    return false
  }
  const segments = value.split('/')
  if (segments.length === 1) {
    return isSafeDeliverableBasename(segments[0]!)
  }
  if (segments.length === 2 && segments[0] === NATIVE_CHAT_DELIVERABLES_SUBDIR) {
    return isSafeDeliverableBasename(segments[1]!)
  }
  return false
}

export function isDeliverableArtifactHref(href: string | undefined): boolean {
  return (
    typeof href === 'string' &&
    href.trim().toLowerCase().startsWith(NATIVE_CHAT_ARTIFACT_HREF_PREFIX)
  )
}

/** Parse and validate an `artifact:<file>` link destination; returns null for any unsafe target. */
export function parseDeliverableArtifactHref(href: string | undefined): string | null {
  if (!isDeliverableArtifactHref(href)) {
    return null
  }
  const raw = href!.trim().slice(NATIVE_CHAT_ARTIFACT_HREF_PREFIX.length)
  if (
    raw.length === 0 ||
    raw.includes('?') ||
    raw.includes('#') ||
    raw.includes('..') ||
    raw.includes('\\') ||
    ENCODED_FORBIDDEN_SEGMENT.test(raw)
  ) {
    return null
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  return isSafeDeliverableArtifactPath(decoded) ? decoded : null
}

function stripLineEnding(line: string): string {
  if (line.endsWith('\r\n')) {
    return line.slice(0, -2)
  }
  return line.endsWith('\n') || line.endsWith('\r') ? line.slice(0, -1) : line
}

function leadingSpaceCount(line: string): number {
  let count = 0
  while (line[count] === ' ') {
    count += 1
  }
  return count
}

function parseAttributes(body: string): Map<string, string> | null {
  const attributes = new Map<string, string>()
  let rest = body.replace(LINE_SPACE, '')
  while (rest.length > 0) {
    const match = ATTRIBUTE_PATTERN.exec(rest)
    if (!match) {
      return null
    }
    const [whole, key, value] = match
    if (attributes.has(key) || hasUnsafeAttributeChars(value)) {
      return null
    }
    attributes.set(key, value)
    rest = rest.slice(whole.length)
    const separator = LINE_SPACE.exec(rest)?.[0] ?? ''
    if (rest.length > 0 && separator.length === 0) {
      return null
    }
    rest = rest.slice(separator.length)
  }
  return attributes
}

/** Parse a whole `::orca-artifact{...}` line, or return null when invalid or unrelated. */
export function parseNativeChatDeliverableArtifactDirectiveLine(
  rawLine: string
): NativeChatDeliverableArtifactDirective | null {
  const line = stripLineEnding(rawLine)
  if (line.length > NATIVE_CHAT_ARTIFACT_DIRECTIVE_MAX_LINE_LENGTH || /[\r\n]/.test(line)) {
    return null
  }
  const indent = leadingSpaceCount(line)
  if (indent > 3 || !line.startsWith(NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER, indent)) {
    return null
  }
  const trimmedEnd = line.replace(/[ \t]+$/, '')
  if (!trimmedEnd.endsWith('}')) {
    return null
  }
  const attributes = parseAttributes(
    trimmedEnd.slice(indent + NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER.length, -1)
  )
  const file = attributes?.get('file')
  if (!attributes || file === undefined || !isSafeDeliverableArtifactPath(file)) {
    return null
  }
  const title = attributes.get('title')?.trim() ?? ''
  const summary = attributes.get('summary')?.trim() ?? ''
  const source = attributes.get('source')?.trim() ?? ''
  if (
    title.length > NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH ||
    summary.length > NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH ||
    source.length > NATIVE_CHAT_ARTIFACT_SOURCE_MAX_LENGTH
  ) {
    return null
  }
  return {
    file,
    title: title.length > 0 ? title : null,
    summary: summary.length > 0 ? summary : null,
    source: source.length > 0 ? source : null
  }
}

/** Replace valid `[label](artifact:<file>)` links with plain `label` while leaving inline backtick code spans untouched. */
export function stripInlineArtifactLinksOutsideCodeSpans(line: string): string {
  if (!line.toLowerCase().includes(NATIVE_CHAT_ARTIFACT_HREF_PREFIX)) {
    return line
  }
  const replaceLinks = (segment: string): string =>
    segment.replace(INLINE_ARTIFACT_LINK_PATTERN, (whole, label: string, href: string) =>
      parseDeliverableArtifactHref(href) ? label : whole
    )
  let result = ''
  let index = 0
  let plainStart = 0
  while (index < line.length) {
    if (line[index] !== '`') {
      index += 1
      continue
    }
    let ticks = 1
    while (line[index + ticks] === '`') {
      ticks += 1
    }
    const opener = '`'.repeat(ticks)
    let close = line.indexOf(opener, index + ticks)
    while (close !== -1) {
      const before = close > 0 ? line[close - 1] : ''
      const after = close + ticks < line.length ? line[close + ticks] : ''
      if (before !== '`' && after !== '`') {
        break
      }
      close = line.indexOf(opener, close + 1)
    }
    if (close === -1) {
      index += ticks
      continue
    }
    result += replaceLinks(line.slice(plainStart, index))
    result += line.slice(index, close + ticks)
    index = close + ticks
    plainStart = index
  }
  return result + replaceLinks(line.slice(plainStart))
}
