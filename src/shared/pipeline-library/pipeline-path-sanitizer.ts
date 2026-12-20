import type {
  PipelineDetectedLocalPath,
  PipelineParameterSlot,
  PipelineSopStep
} from './pipeline-library-types'
import { extractPipelineParameterSlots } from './pipeline-slot-parser'

// Matches local absolute paths on macOS/Linux (`/Users/...`, `/home/...`) and Windows (`C:\...`, `D:/...`).
const LOCAL_PATH_RE =
  /(?:^|[\s"'`(,=])((?:[A-Za-z]:[\\/][^\s"'`<>|*?()[\]{},;]+)|(?:\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/[^\s"'`<>|*?()[\]{},;]+)*))/g

export function detectLocalAbsolutePaths(markdown: string): PipelineDetectedLocalPath[] {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const matches: PipelineDetectedLocalPath[] = []
  const slotByPath = new Map<string, string>()
  let offset = 0

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]
    LOCAL_PATH_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = LOCAL_PATH_RE.exec(line)) !== null) {
      const captured = match[1]
      if (!captured) {
        continue
      }
      const trimmedPath = captured.replace(/[.,;:!?]+$/, '')
      if (!trimmedPath) {
        continue
      }
      const rawIndexInMatch = match[0].indexOf(captured)
      const startInLine = match.index + rawIndexInMatch
      // Skip URL schemes like `https://` or `file://`.
      const before = line.slice(Math.max(0, startInLine - 8), startInLine)
      if (before.endsWith('://')) {
        continue
      }

      let suggestedSlot = slotByPath.get(trimmedPath)
      if (!suggestedSlot) {
        const nextIndex = slotByPath.size + 1
        suggestedSlot = nextIndex === 1 ? 'target_path' : `target_path_${nextIndex}`
        slotByPath.set(trimmedPath, suggestedSlot)
      }

      matches.push({
        rawPath: trimmedPath,
        line: lineIndex + 1,
        start: offset + startInLine,
        end: offset + startInLine + trimmedPath.length,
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
  const detected = detectLocalAbsolutePaths(normalized)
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

export function parsePipelineSopSteps(markdown: string): PipelineSopStep[] {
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
      steps.push({
        index: steps.length + 1,
        title: currentTitle ?? `Step ${steps.length + 1}`,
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
