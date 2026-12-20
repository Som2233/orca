import type { PipelineParameterSlot } from './pipeline-library-types'

export {
  detectLocalAbsolutePaths,
  parsePipelineSopSteps,
  sanitizeLocalAbsolutePaths,
  type SanitizeLocalPathsResult
} from './pipeline-path-sanitizer'

const SLOT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const CHECKBOX_TOKEN_RE = /^(?:[xX ])$/
const PRECEDING_IDENTIFIER_RE = /[A-Za-z0-9_.$)]/

// Matches both `[param_name]` and `{{param_name}}` placeholders.
const PLACEHOLDER_TOKEN_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_-]{0,63})\s*\}\}|\[([^[\]\r\n]{1,64})\]/g

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const REFERENCE_DEF_RE = /^ {0,3}\[[^\]]+\]:\s+/

export type PlaceholderMatch = {
  name: string
  raw: string
  syntax: 'bracket' | 'mustache'
  start: number
  end: number
}

function isEscaped(line: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && line[i] === '\\'; i -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

function isFenceClosingLine(line: string, markerChar: string, markerLength: number): boolean {
  const trimmed = line.trim()
  if (trimmed.length < markerLength) {
    return false
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== markerChar) {
      return false
    }
  }
  return true
}

function findPlaceholderMatchesInLine(
  line: string,
  lineOffset: number,
  insideCodeFence: boolean
): PlaceholderMatch[] {
  if (REFERENCE_DEF_RE.test(line)) {
    return []
  }
  const matches: PlaceholderMatch[] = []
  PLACEHOLDER_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PLACEHOLDER_TOKEN_RE.exec(line)) !== null) {
    const start = match.index
    const raw = match[0]
    const end = start + raw.length
    if (isEscaped(line, start)) {
      continue
    }

    if (match[1]) {
      matches.push({
        name: match[1],
        raw,
        syntax: 'mustache',
        start: lineOffset + start,
        end: lineOffset + end
      })
      continue
    }

    const inner = match[2]
    if (!inner || CHECKBOX_TOKEN_RE.test(inner) || !SLOT_NAME_RE.test(inner)) {
      continue
    }

    // Ignore Markdown image `![alt](...)`, inline link `[label](url)`, and reference link `[label][ref]`.
    const prevChar = start > 0 ? line[start - 1] : ''
    const nextChar = end < line.length ? line[end] : ''
    if (prevChar === '!' || prevChar === ']' || nextChar === '(' || nextChar === '[') {
      continue
    }
    // Ignore array/property indexing like `items[index]` or `map[key]`.
    if (prevChar && PRECEDING_IDENTIFIER_RE.test(prevChar)) {
      continue
    }
    if (insideCodeFence && inner.length === 1) {
      continue
    }
    if (/^\s*[-*+]\s+$/.test(line.slice(0, start)) && inner.length === 1) {
      continue
    }

    matches.push({
      name: inner,
      raw,
      syntax: 'bracket',
      start: lineOffset + start,
      end: lineOffset + end
    })
  }
  return matches
}

export function findPipelinePlaceholderMatches(markdown: string): PlaceholderMatch[] {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const out: PlaceholderMatch[] = []
  let offset = 0
  let fenceChar: string | null = null
  let fenceLength = 0

  for (const line of lines) {
    if (fenceChar) {
      if (isFenceClosingLine(line, fenceChar, fenceLength)) {
        fenceChar = null
        fenceLength = 0
      } else {
        out.push(...findPlaceholderMatchesInLine(line, offset, true))
      }
      offset += line.length + 1
      continue
    }

    const fenceOpen = FENCE_OPEN_RE.exec(line)
    if (fenceOpen) {
      fenceChar = fenceOpen[1][0]
      fenceLength = fenceOpen[1].length
      offset += line.length + 1
      continue
    }

    out.push(...findPlaceholderMatchesInLine(line, offset, false))
    offset += line.length + 1
  }

  return out
}

export function extractPipelineParameterSlots(
  markdown: string,
  existingSlots: readonly PipelineParameterSlot[] = []
): PipelineParameterSlot[] {
  const existingByName = new Map<string, PipelineParameterSlot>()
  for (const slot of existingSlots) {
    const trimmedName = slot.name.trim()
    if (SLOT_NAME_RE.test(trimmedName) && !existingByName.has(trimmedName)) {
      existingByName.set(trimmedName, {
        name: trimmedName,
        required: slot.required,
        ...(slot.defaultValue !== undefined ? { defaultValue: slot.defaultValue } : {}),
        ...(slot.description !== undefined ? { description: slot.description } : {})
      })
    }
  }

  const orderedNames: string[] = []
  const seen = new Set<string>()
  for (const match of findPipelinePlaceholderMatches(markdown)) {
    if (!seen.has(match.name)) {
      seen.add(match.name)
      orderedNames.push(match.name)
    }
  }

  return orderedNames.map((name) => {
    const existing = existingByName.get(name)
    if (existing) {
      return existing
    }
    return { name, required: true }
  })
}

export function normalizeParameterSlotName(input: string, fallback = 'parameter_slot'): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[0-9]+/, '')
    .slice(0, 64)
  return cleaned && SLOT_NAME_RE.test(cleaned) ? cleaned : fallback
}

export function convertSelectionToParameterSlot(
  markdown: string,
  selectionStart: number,
  selectionEnd: number,
  explicitSlotName?: string
): {
  markdown: string
  slotName: string
  selectionStart: number
  selectionEnd: number
} {
  const clampedStart = Math.max(0, Math.min(selectionStart, markdown.length))
  const clampedEnd = Math.max(clampedStart, Math.min(selectionEnd, markdown.length))
  const selectedText = markdown.slice(clampedStart, clampedEnd)
  const slotName = normalizeParameterSlotName(
    explicitSlotName?.trim() || selectedText,
    'parameter_slot'
  )
  const token = `[${slotName}]`
  const nextMarkdown = `${markdown.slice(0, clampedStart)}${token}${markdown.slice(clampedEnd)}`
  return {
    markdown: nextMarkdown,
    slotName,
    selectionStart: clampedStart,
    selectionEnd: clampedStart + token.length
  }
}
