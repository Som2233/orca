import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'

export type ReleaseNoteEntry = {
  readonly version?: string | null
  readonly note?: string | null
}

export type RawReleaseNotes =
  | string
  | readonly (string | ReleaseNoteEntry | null | undefined)[]
  | null
  | undefined

const MAX_RAW_RELEASE_NOTES_LENGTH = 100_000
const MAX_RELEASE_NOTES_LENGTH = 20_000
const MAX_SANITIZE_PASSES = 6

// Explicit standard HTML tag allowlist preserves technical Markdown like `<path>`, `Array<string>`, `<skill>`, `<bot>`.
const HTML_TAG_ALLOWLIST =
  'a|abbr|article|aside|b|blockquote|body|br|button|code|dd|del|details|div|dl|dt|em|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|li|link|main|mark|meta|nav|noscript|object|ol|option|p|pre|q|s|script|section|select|small|source|span|strong|style|sub|summary|sup|svg|table|tbody|td|textarea|tfoot|th|thead|title|tr|u|ul|video'

const BLOCK_TAG_NAMES =
  'p|div|h[1-6]|ul|ol|blockquote|pre|tr|hr|section|article|header|footer|table|thead|tbody|tfoot|details|summary'

const BOOLEAN_ATTR_TAG_NAMES = 'details|input|button|select|option|textarea|video'

// All regexes below avoid nested/overlapping quantifiers so scanning stays strictly linear in input length.
const DANGEROUS_BLOCK_PATTERNS: readonly RegExp[] = [
  /<!--[\s\S]*?(?:-->|$)/g,
  /<script(?:[\s/][^<>]*)?>[\s\S]*?(?:<\/script[ \t\r\n]*>|$)/gi,
  /<style(?:[\s/][^<>]*)?>[\s\S]*?(?:<\/style[ \t\r\n]*>|$)/gi,
  /<iframe(?:[\s/][^<>]*)?>[\s\S]*?(?:<\/iframe[ \t\r\n]*>|$)/gi,
  /<object(?:[\s/][^<>]*)?>[\s\S]*?(?:<\/object[ \t\r\n]*>|$)/gi,
  /<embed(?:[\s/][^<>]*)?>[\s\S]*?(?:<\/embed[ \t\r\n]*>|$)/gi,
  /<svg(?:[\s/][^<>]*)?>[\s\S]*?(?:<\/svg[ \t\r\n]*>|$)/gi
]

const BR_TAG_RE = /<br(?:[ \t]*\/?|[\s/][^<>=]*=[^<>]*\/?)>/gi
const LI_OPEN_RE = /(?:\n[ \t]*)?<li(?:[ \t]*|[\s/][^<>=]*=[^<>]*)>[ \t]*/gi
const LI_CLOSE_RE = /<\/li[ \t]*>/gi
const BLOCK_TAG_RE = new RegExp(
  `<(?:\\/(?:${BLOCK_TAG_NAMES})[ \\t]*|(?:${BLOCK_TAG_NAMES})(?:[ \\t]*\\/?|[\\s/][^<>=]*=[^<>]*\\/?))>`,
  'gi'
)
const ALLOWLIST_NO_ATTR_TAG_RE = new RegExp(`<\\/?(?:${HTML_TAG_ALLOWLIST})[ \\t]*\\/?>`, 'gi')
const ALLOWLIST_ATTR_TAG_RE = new RegExp(
  `<(?:${HTML_TAG_ALLOWLIST})[\\s/][^<>=]*=[^<>]*\\/?>`,
  'gi'
)
const ALLOWLIST_BOOLEAN_ATTR_TAG_RE = new RegExp(
  `<(?:${BOOLEAN_ATTR_TAG_NAMES})[ \\t]+[a-zA-Z][a-zA-Z0-9-]*[ \\t]*\\/?>`,
  'gi'
)
const ALLOWLIST_UNCLOSED_TRAILING_TAG_RE = new RegExp(
  `<(?:${HTML_TAG_ALLOWLIST})[\\s/][^<>=]*=[^<>]*$`,
  'gi'
)
const DANGEROUS_UNCLOSED_TRAILING_TAG_RE =
  /<(?:script|style|iframe|object|embed|svg)(?:[\s/][^<>]*)?$/gi

const HTML_ENTITY_RE = /&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi

function decodeBasicHtmlEntities(text: string): string {
  return text.replace(HTML_ENTITY_RE, (entity) => {
    switch (entity.toLowerCase()) {
      case '&amp;':
        return '&'
      case '&lt;':
        return '<'
      case '&gt;':
        return '>'
      case '&quot;':
        return '"'
      case '&apos;':
      case '&#39;':
      case '&#x27;':
        return "'"
      case '&nbsp;':
        return ' '
      default:
        return entity
    }
  })
}

function trimTrailingHorizontalSpaces(line: string): string {
  let end = line.length
  while (end > 0) {
    const code = line.charCodeAt(end - 1)
    if (code !== 0x20 && code !== 0x09) {
      break
    }
    end -= 1
  }
  return end === line.length ? line : line.slice(0, end)
}

function stripHtmlToPlainText(raw: string): string {
  const bounded =
    raw.length > MAX_RAW_RELEASE_NOTES_LENGTH
      ? sliceAtCodeUnitLimit(raw, MAX_RAW_RELEASE_NOTES_LENGTH)
      : raw
  let text = bounded.replace(/\r\n?/g, '\n')

  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const before = text
    for (const pattern of DANGEROUS_BLOCK_PATTERNS) {
      text = text.replace(pattern, '')
    }
    if (text !== before) {
      continue
    }
    text = text
      .replace(BR_TAG_RE, '\n')
      .replace(LI_OPEN_RE, '\n- ')
      .replace(LI_CLOSE_RE, '')
      .replace(BLOCK_TAG_RE, '\n\n')
      .replace(ALLOWLIST_NO_ATTR_TAG_RE, '')
      .replace(ALLOWLIST_ATTR_TAG_RE, '')
      .replace(ALLOWLIST_BOOLEAN_ATTR_TAG_RE, '')
      .replace(ALLOWLIST_UNCLOSED_TRAILING_TAG_RE, '')
      .replace(DANGEROUS_UNCLOSED_TRAILING_TAG_RE, '')
    if (text === before) {
      break
    }
  }

  return decodeBasicHtmlEntities(text)
}

function normalizeTextWhitespace(text: string): string | null {
  const lines = text.split('\n').map(trimTrailingHorizontalSpaces)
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
  const normalized = lines
    .slice(start, end)
    .map((line) => (line.trim().length === 0 ? '' : line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')

  if (normalized.length > MAX_RELEASE_NOTES_LENGTH) {
    return `${sliceAtCodeUnitLimit(normalized, MAX_RELEASE_NOTES_LENGTH - 1).trimEnd()}…`
  }
  return normalized
}

function sanitizeSingleReleaseNote(raw: string): string | null {
  if (!raw || raw.trim().length === 0) {
    return null
  }
  return normalizeTextWhitespace(stripHtmlToPlainText(raw))
}

function formatReleaseNoteEntry(entry: unknown): string | null {
  if (typeof entry === 'string') {
    return sanitizeSingleReleaseNote(entry)
  }
  if (!entry || typeof entry !== 'object') {
    return null
  }
  const rawNote = 'note' in entry ? entry.note : null
  if (typeof rawNote !== 'string') {
    return null
  }
  const note = sanitizeSingleReleaseNote(rawNote)
  if (!note) {
    return null
  }
  const rawVersion = 'version' in entry ? entry.version : null
  const version =
    typeof rawVersion === 'string'
      ? sanitizeSingleReleaseNote(rawVersion)?.replace(/\s+/g, ' ')
      : null
  if (!version) {
    return note
  }
  return `${version}\n${note}`
}

/** Normalizes electron-updater releaseNotes (string or ReleaseNoteInfo[]) into XSS-safe plain text. */
export function normalizeReleaseNotes(raw: unknown): string | null {
  if (typeof raw === 'string') {
    return sanitizeSingleReleaseNote(raw)
  }
  if (!Array.isArray(raw)) {
    return null
  }
  const sections: string[] = []
  for (const item of raw) {
    const formatted = formatReleaseNoteEntry(item)
    if (formatted) {
      sections.push(formatted)
    }
  }
  if (sections.length === 0) {
    return null
  }
  return normalizeTextWhitespace(sections.join('\n\n'))
}
