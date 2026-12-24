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

const MAX_RELEASE_NOTES_LENGTH = 20_000
const MAX_SANITIZE_PASSES = 6

const DANGEROUS_BLOCK_PATTERNS: readonly RegExp[] = [
  /<!--[\s\S]*?(?:-->|$)/g,
  /<script(?:[\s/][^<>]*?)?>[\s\S]*?(?:<\/script\s*>|$)/gi,
  /<style(?:[\s/][^<>]*?)?>[\s\S]*?(?:<\/style\s*>|$)/gi,
  /<iframe(?:[\s/][^<>]*?)?>[\s\S]*?(?:<\/iframe\s*>|$)/gi,
  /<object(?:[\s/][^<>]*?)?>[\s\S]*?(?:<\/object\s*>|$)/gi,
  /<embed(?:[\s/][^<>]*?)?>[\s\S]*?(?:<\/embed\s*>|$)/gi,
  /<svg(?:[\s/][^<>]*?)?>[\s\S]*?(?:<\/svg\s*>|$)/gi
]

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

function stripHtmlToPlainText(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n')

  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const before = text
    for (const pattern of DANGEROUS_BLOCK_PATTERNS) {
      text = text.replace(pattern, '')
    }
    text = text
      .replace(/<br(?:[\s/][^<>]*?)?>/gi, '\n')
      .replace(/[ \t]*\n?[ \t]*<li(?:[\s/][^<>]*?)?>[ \t]*/gi, '\n- ')
      .replace(/<\/li\s*>/gi, '')
      .replace(
        /<\/?(?:p|div|h[1-6]|ul|ol|blockquote|pre|tr|hr|section|article|header|footer)(?:[\s/][^<>]*?)?>/gi,
        '\n\n'
      )
      .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:[\s/][^<>]*?)?\/?>/g, '')
      .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:[\s/][^<>]*)?$/g, '')
    if (text === before) {
      break
    }
  }

  return decodeBasicHtmlEntities(text)
}

function normalizeTextWhitespace(text: string): string | null {
  const lines = text.split('\n').map((line) => line.replace(/[ \t]+$/g, ''))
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
