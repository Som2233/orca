import type {
  PipelineDetectedLocalPath,
  PipelineParameterSlot,
  PipelineSopStep
} from './pipeline-library-types'
import {
  extractPipelineParameterSlots,
  findPipelinePlaceholderMatches
} from './pipeline-slot-parser'

type TextSpan = { start: number; end: number }

type CandidateMatch = {
  rawPath: string
  startInLine: number
  endInLine: number
}

// Excludes `https?://` URLs (including query parameters) from local-path detection.
const HTTP_URL_RE = /https?:\/\/[^\s"'`<>()[\]]+(?:\([^\s"'`<>()[\]]*\)[^\s"'`<>()[\]]*)*/gi

// Matches Markdown inline links `[label](target)` so non-`file://` relative paths can be excluded.
const MARKDOWN_LINK_TARGET_RE = /\]\(\s*([^)\r\n]+?)\s*\)/g

// Matches quoted `file://` URLs (supporting spaces and parentheses inside quotes).
const QUOTED_FILE_URL_RE = /(['"`])(file:\/\/[^\r\n"'`<>]+)\1/gi

// Matches unquoted `file://` URLs (local Unix, Windows drive, localhost, or UNC forms).
const FILE_URL_RE = /file:\/\/[^\s"'`<>()[\]{},;]+/gi

// Matches quoted local paths (supporting spaces and parentheses): Unix home, Windows drive, or UNC.
const QUOTED_LOCAL_PATH_RE =
  /(['"`])((?:(?:[A-Za-z]:[\\/])|(?:\\\\[A-Za-z0-9._-]+\\[^\r\n"'`<>|*?\\/]+)|(?:\/(?:Users|home)\/[A-Za-z0-9._-]+))[^\r\n"'`<>|*?]*)\1/g

// Matches unquoted local paths: Windows UNC, Windows drive, or Unix `/Users/...` & `/home/...`.
const UNQUOTED_LOCAL_PATH_RE =
  /(?:^|[\s"'`(,=])((?:\\\\[A-Za-z0-9._-]+\\[^\s"'`<>|*?()[\]{},;\\/]+(?:\\[^\s"'`<>|*?()[\]{},;]+)*)|(?:[A-Za-z]:[\\/][^\s"'`<>|*?()[\]{},;]+)|(?:\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/[^\s"'`<>|*?()[\]{},;]+)*))/g

function collectExclusionSpans(line: string): TextSpan[] {
  const spans: TextSpan[] = []
  HTTP_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = HTTP_URL_RE.exec(line)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length })
  }

  MARKDOWN_LINK_TARGET_RE.lastIndex = 0
  while ((match = MARKDOWN_LINK_TARGET_RE.exec(line)) !== null) {
    const target = match[1]?.trim() ?? ''
    if (target && !/^file:\/\//i.test(target)) {
      const targetStart = match.index + match[0].indexOf(match[1])
      spans.push({ start: targetStart, end: targetStart + match[1].length })
    }
  }
  return spans
}

function isInsideSpans(start: number, end: number, spans: readonly TextSpan[]): boolean {
  return spans.some((span) => start < span.end && end > span.start)
}

function collectLineCandidates(line: string): CandidateMatch[] {
  const exclusions = collectExclusionSpans(line)
  const accepted: CandidateMatch[] = []

  const tryAdd = (rawPath: string, startInLine: number): void => {
    const trimmed = rawPath.replace(/[.,;:!?]+$/, '')
    if (!trimmed) {
      return
    }
    const endInLine = startInLine + trimmed.length
    if (isInsideSpans(startInLine, endInLine, exclusions)) {
      return
    }
    if (accepted.some((item) => startInLine < item.endInLine && endInLine > item.startInLine)) {
      return
    }
    accepted.push({ rawPath: trimmed, startInLine, endInLine })
  }

  // 1. `file://` URLs (quoted first, then unquoted) take precedence so inner paths are not split out.
  QUOTED_FILE_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = QUOTED_FILE_URL_RE.exec(line)) !== null) {
    const inner = match[2]
    if (!inner) {
      continue
    }
    tryAdd(inner, match.index + 1)
  }

  FILE_URL_RE.lastIndex = 0
  while ((match = FILE_URL_RE.exec(line)) !== null) {
    tryAdd(match[0], match.index)
  }

  // 2. Quoted local paths (preserves spaces and parentheses inside `"..."`, `'...'`, or `` `...` ``).
  QUOTED_LOCAL_PATH_RE.lastIndex = 0
  while ((match = QUOTED_LOCAL_PATH_RE.exec(line)) !== null) {
    const inner = match[2]
    if (!inner) {
      continue
    }
    const startInLine = match.index + 1
    tryAdd(inner, startInLine)
  }

  // 3. Unquoted UNC, Windows drive, and Unix `/Users/...` or `/home/...` paths.
  UNQUOTED_LOCAL_PATH_RE.lastIndex = 0
  while ((match = UNQUOTED_LOCAL_PATH_RE.exec(line)) !== null) {
    const captured = match[1]
    if (!captured) {
      continue
    }
    const startInLine = match.index + match[0].indexOf(captured)
    const before = line.slice(Math.max(0, startInLine - 8), startInLine)
    if (before.endsWith('://')) {
      continue
    }
    tryAdd(captured, startInLine)
  }

  return accepted.sort((a, b) => a.startInLine - b.startInLine)
}

function buildReservedSlotNames(
  markdown: string,
  existingSlots: readonly PipelineParameterSlot[]
): Set<string> {
  const reserved = new Set<string>()
  for (const slot of existingSlots) {
    const trimmed = slot.name.trim()
    if (trimmed) {
      reserved.add(trimmed)
    }
  }
  for (const placeholder of findPipelinePlaceholderMatches(markdown)) {
    reserved.add(placeholder.name)
  }
  return reserved
}

function allocateNextTargetPathSlot(usedNames: Set<string>): string {
  if (!usedNames.has('target_path')) {
    usedNames.add('target_path')
    return 'target_path'
  }
  for (let index = 2; ; index += 1) {
    const candidate = `target_path_${index}`
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate)
      return candidate
    }
  }
}

export function detectLocalAbsolutePaths(
  markdown: string,
  existingSlots: readonly PipelineParameterSlot[] = []
): PipelineDetectedLocalPath[] {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const matches: PipelineDetectedLocalPath[] = []
  const slotByPath = new Map<string, string>()
  const usedSlotNames = buildReservedSlotNames(normalized, existingSlots)
  let offset = 0

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]
    const candidates = collectLineCandidates(line)
    for (const candidate of candidates) {
      let suggestedSlot = slotByPath.get(candidate.rawPath)
      if (!suggestedSlot) {
        suggestedSlot = allocateNextTargetPathSlot(usedSlotNames)
        slotByPath.set(candidate.rawPath, suggestedSlot)
      }
      matches.push({
        rawPath: candidate.rawPath,
        line: lineIndex + 1,
        start: offset + candidate.startInLine,
        end: offset + candidate.endInLine,
        suggestedSlot
      })
    }
    offset += line.length + 1
  }

  return matches
}

export type SanitizeLocalPathsResult = {
  markdown: string
  slots: PipelineParameterSlot[]
  replacements: { rawPath: string; slotName: string; count: number }[]
}

export function sanitizeLocalAbsolutePaths(
  markdown: string,
  existingSlots: readonly PipelineParameterSlot[] = []
): SanitizeLocalPathsResult {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const detected = detectLocalAbsolutePaths(normalized, existingSlots)
  if (detected.length === 0) {
    return {
      markdown: normalized,
      slots: extractPipelineParameterSlots(normalized, existingSlots),
      replacements: []
    }
  }

  let updated = ''
  let cursor = 0
  const countsByPath = new Map<string, { slotName: string; count: number }>()

  for (const item of detected) {
    if (item.start < cursor) {
      continue
    }
    updated += normalized.slice(cursor, item.start)
    updated += `[${item.suggestedSlot}]`
    cursor = item.end
    const existing = countsByPath.get(item.rawPath)
    if (existing) {
      existing.count += 1
    } else {
      countsByPath.set(item.rawPath, { slotName: item.suggestedSlot, count: 1 })
    }
  }
  updated += normalized.slice(cursor)

  const slots = extractPipelineParameterSlots(updated, existingSlots)
  const replacements = [...countsByPath.entries()].map(([rawPath, info]) => ({
    rawPath,
    slotName: info.slotName,
    count: info.count
  }))

  return { markdown: updated, slots, replacements }
}

export function parsePipelineSopSteps(
  markdown: string,
  formatFallbackTitle: (index: number) => string = (index) => `Step ${index}`
): PipelineSopStep[] {
  const normalized = markdown.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return []
  }

  const lines = normalized.split('\n')
  const steps: PipelineSopStep[] = []
  let currentTitle: string | null = null
  let currentLines: string[] = []

  const flush = (): void => {
    const content = currentLines.join('\n').trim()
    if (currentTitle !== null || content) {
      const index = steps.length + 1
      steps.push({
        index,
        title: currentTitle ?? formatFallbackTitle(index),
        content
      })
    }
    currentTitle = null
    currentLines = []
  }

  for (const line of lines) {
    const headingMatch = /^#{2,3}\s+(.+)$/.exec(line)
    if (headingMatch) {
      flush()
      currentTitle = headingMatch[1].trim()
      continue
    }
    const numberedMatch = /^(\d+)\.\s+(.+)$/.exec(line)
    if (numberedMatch && steps.length === 0 && currentTitle === null && currentLines.length === 0) {
      currentTitle = numberedMatch[2].trim()
      continue
    }
    if (numberedMatch && currentTitle !== null && currentLines.length === 0) {
      flush()
      currentTitle = numberedMatch[2].trim()
      continue
    }
    currentLines.push(line)
  }
  flush()

  return steps
}
