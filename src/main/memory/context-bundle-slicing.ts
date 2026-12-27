import {
  estimateCjkSafeTokens,
  type ContextBundleRole
} from '../../shared/memory/three-domain-memory-types'

const REDLINE_HEADING_PATTERN = /^(#{2,3})\s*(?:红线|紅線|red\s*lines?\b)/i
const ANY_SECTION_HEADING_PATTERN = /^(#{1,6})\s+/
const WIKI_POINTER_PATTERN = /\[\[([^\]]+)\]\]/g
const PINNED_LINE_PATTERN = /\[pinned\]/i

function nextHtmlCommentState(
  trimmed: string,
  inComment: boolean
): { skip: boolean; next: boolean } {
  if (inComment) {
    return { skip: true, next: !trimmed.includes('-->') }
  }
  if (trimmed.startsWith('<!--')) {
    return { skip: true, next: !trimmed.includes('-->') }
  }
  return { skip: false, next: false }
}

export function capMemoryLines(text: string | null, maxLines: number): string | null {
  if (!text) {
    return null
  }
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return null
  }
  const lines = normalized.split('\n')
  return lines.length <= maxLines ? normalized : lines.slice(0, maxLines).join('\n')
}

/** Extracts `## 红线` / `## Red Lines` section plus any standalone `[pinned]` rules from SCOPE.md. */
export function extractScopeRedlines(scopeContent: string | null): string | null {
  if (!scopeContent) {
    return null
  }
  const lines = scopeContent.replace(/\r\n/g, '\n').split('\n')
  const redlineSectionLines: string[] = []
  const extraPinnedLines: string[] = []
  const seen = new Set<string>()
  let redlineHeadingLevel: number | null = null
  let inHtmlComment = false

  for (const line of lines) {
    const trimmed = line.trim()
    const commentState = nextHtmlCommentState(trimmed, inHtmlComment)
    inHtmlComment = commentState.next

    const redlineMatch = REDLINE_HEADING_PATTERN.exec(trimmed)
    if (redlineMatch) {
      redlineHeadingLevel = redlineMatch[1].length
      if (!seen.has(trimmed)) {
        redlineSectionLines.push(line)
        seen.add(trimmed)
      }
      continue
    }
    if (redlineHeadingLevel !== null) {
      const headingMatch = ANY_SECTION_HEADING_PATTERN.exec(trimmed)
      if (headingMatch && headingMatch[1].length <= redlineHeadingLevel) {
        redlineHeadingLevel = null
      }
    }
    if (redlineHeadingLevel !== null) {
      if (!commentState.skip) {
        redlineSectionLines.push(line)
        if (trimmed) {
          seen.add(trimmed)
        }
      }
    } else if (!commentState.skip && PINNED_LINE_PATTERN.test(line) && !seen.has(trimmed)) {
      extraPinnedLines.push(line)
      seen.add(trimmed)
    }
  }

  const combined: string[] = []
  if (redlineSectionLines.length > 0) {
    combined.push(redlineSectionLines.join('\n').trim())
  }
  if (extraPinnedLines.length > 0) {
    if (redlineSectionLines.length === 0) {
      combined.push('## Red Lines [pinned]')
    }
    combined.push(extraPinnedLines.join('\n').trim())
  }
  const result = combined.join('\n').trim()
  return result.length > 0 ? result : null
}

export function extractScopeNonRedlineBody(scopeContent: string | null): string | null {
  if (!scopeContent) {
    return null
  }
  const lines = scopeContent.replace(/\r\n/g, '\n').split('\n')
  const kept: string[] = []
  let redlineHeadingLevel: number | null = null
  let inHtmlComment = false

  for (const line of lines) {
    const trimmed = line.trim()
    const commentState = nextHtmlCommentState(trimmed, inHtmlComment)
    inHtmlComment = commentState.next

    const redlineMatch = REDLINE_HEADING_PATTERN.exec(trimmed)
    if (redlineMatch) {
      redlineHeadingLevel = redlineMatch[1].length
      continue
    }
    if (redlineHeadingLevel !== null) {
      const headingMatch = ANY_SECTION_HEADING_PATTERN.exec(trimmed)
      if (headingMatch && headingMatch[1].length <= redlineHeadingLevel) {
        redlineHeadingLevel = null
      }
    }
    if (redlineHeadingLevel === null && (commentState.skip || !PINNED_LINE_PATTERN.test(line))) {
      kept.push(line)
    }
  }
  const result = kept.join('\n').trim()
  return result.length > 0 ? result : null
}

export function extractWikiPointers(
  scopeContent: string | null,
  explicitPointers?: readonly string[]
): string[] {
  const pointers: string[] = []
  const seen = new Set<string>()
  const add = (value: string) => {
    const trimmed = value.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      pointers.push(trimmed)
    }
  }
  for (const pointer of explicitPointers ?? []) {
    add(pointer)
  }
  if (scopeContent) {
    for (const match of scopeContent.matchAll(WIKI_POINTER_PATTERN)) {
      add(match[1])
    }
  }
  return pointers
}

export function trimLinesToTokenBudget(
  text: string,
  budgetTokens: number
): { text: string; truncated: boolean } {
  if (budgetTokens <= 0) {
    return { text: '', truncated: text.length > 0 }
  }
  if (estimateCjkSafeTokens(text) <= budgetTokens) {
    return { text, truncated: false }
  }
  const lines = text.split('\n')
  const kept: string[] = []
  for (const line of lines) {
    const candidate = kept.length > 0 ? `${kept.join('\n')}\n${line}` : line
    if (estimateCjkSafeTokens(candidate) > budgetTokens) {
      break
    }
    kept.push(line)
  }
  if (kept.length === 0 && lines.length > 0) {
    let prefix = lines[0]
    while (prefix.length > 1 && estimateCjkSafeTokens(prefix) > budgetTokens) {
      prefix = prefix.slice(0, Math.max(1, Math.floor(prefix.length * 0.75)))
    }
    return { text: estimateCjkSafeTokens(prefix) <= budgetTokens ? prefix : '', truncated: true }
  }
  return { text: kept.join('\n'), truncated: true }
}

export function buildBundleBodyParts(bundle: {
  roleView: ContextBundleRole
  scopeKey: string | null
  scopeRedlines: string | null
  scopeOverview: string | null
  wikiPointers: readonly string[]
  sharedWorkflowIndex: string | null
}): string {
  const sections: string[] = []
  const scopeLabel = bundle.scopeKey ?? 'shared'

  if (bundle.roleView === 'verifier') {
    if (bundle.scopeRedlines) {
      sections.push(`# Scope Red Lines (${scopeLabel})\n${bundle.scopeRedlines}`)
    }
    return sections.join('\n\n').trim()
  }

  if (bundle.scopeRedlines || bundle.scopeOverview) {
    const scopeParts = [bundle.scopeRedlines, bundle.scopeOverview].filter(Boolean)
    sections.push(`# Scope Memory (${scopeLabel})\n${scopeParts.join('\n\n')}`)
  }

  if (bundle.roleView === 'worker' && bundle.wikiPointers.length > 0) {
    sections.push(
      `# Cited Pointers\n${bundle.wikiPointers.map((pointer) => `- [[${pointer}]]`).join('\n')}`
    )
  }

  if (bundle.roleView === 'primary' && bundle.sharedWorkflowIndex) {
    sections.push(`# Shared Workflow Index\n${bundle.sharedWorkflowIndex}`)
  }

  return sections.join('\n\n').trim()
}
