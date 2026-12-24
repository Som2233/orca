import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import YAML from 'yaml'

// Control characters other than LF/TAB cannot be encoded cleanly in a YAML literal block scalar.
function hasYamlLiteralUnsafeControlChar(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f)
    ) {
      return true
    }
  }
  return false
}

export function normalizeCustomReleaseNotes(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n').map((line) => line.replace(/[ \t]+$/g, ''))
  let start = 0
  while (start < lines.length && lines[start].trim().length === 0) {
    start += 1
  }
  let end = lines.length
  while (end > start && lines[end - 1].trim().length === 0) {
    end -= 1
  }
  if (start >= end) {
    return ''
  }
  return lines.slice(start, end).join('\n')
}

export function buildDefaultCustomReleaseNotes({ version, repo }) {
  return [`## Orca v${version}`, '', `- Custom Windows release for ${repo}.`].join('\n')
}

/**
 * Resolves release notes with explicit precedence:
 * 1. `--notes-file <path>` (takes priority when both `--notes-file` and `--notes` are supplied)
 * 2. `--notes <text>`
 * 3. Default generated release notes for the version and repository
 */
export function resolveCustomReleaseNotes({ version, repo, notesFile, notes }) {
  if (notesFile !== undefined) {
    const resolvedPath = resolve(notesFile)
    if (!existsSync(resolvedPath)) {
      throw new Error(`Release notes file does not exist: ${resolvedPath}`)
    }
    const stats = statSync(resolvedPath)
    if (!stats.isFile()) {
      throw new Error(`Release notes path is not a file: ${resolvedPath}`)
    }
    const normalized = normalizeCustomReleaseNotes(readFileSync(resolvedPath, 'utf8'))
    if (!normalized) {
      throw new Error(`Release notes file is empty after trimming: ${resolvedPath}`)
    }
    return { releaseNotes: normalized, source: 'notes-file' }
  }

  if (notes !== undefined) {
    const normalized = normalizeCustomReleaseNotes(notes)
    if (!normalized) {
      throw new Error('Invalid --notes: release notes text must be non-empty')
    }
    return { releaseNotes: normalized, source: 'notes' }
  }

  return {
    releaseNotes: buildDefaultCustomReleaseNotes({ version, repo }),
    source: 'default'
  }
}

export function formatYamlReleaseNotesField(releaseNotes) {
  const normalized = normalizeCustomReleaseNotes(releaseNotes)
  if (!normalized) {
    throw new Error('Cannot serialize empty releaseNotes into update manifest')
  }
  if (hasYamlLiteralUnsafeControlChar(normalized)) {
    return YAML.stringify({ releaseNotes: normalized }).trimEnd()
  }
  // Explicit indent indicator `|2-` preserves leading spaces on any line and strips the trailing newline.
  const indentedLines = normalized.split('\n').map((line) => (line.length === 0 ? '' : `  ${line}`))
  return `releaseNotes: |2-\n${indentedLines.join('\n')}`
}

function stripTopLevelYamlField(manifestLines, fieldName) {
  const prefixRe = new RegExp(`^${fieldName}:(?:\\s|$)`)
  const result = []
  let skipping = false
  for (const line of manifestLines) {
    if (skipping) {
      if (line.length === 0 || /^\s/.test(line)) {
        continue
      }
      skipping = false
    }
    if (prefixRe.test(line)) {
      skipping = true
      continue
    }
    result.push(line)
  }
  while (result.length > 0 && (result.at(-1)?.trim().length ?? 0) === 0) {
    result.pop()
  }
  return result
}

export function upsertReleaseNotesInManifest(manifestText, releaseNotes) {
  if (typeof manifestText !== 'string' || manifestText.trim().length === 0) {
    throw new Error('Windows update manifest (latest.yml) is empty')
  }
  const normalizedNotes = normalizeCustomReleaseNotes(releaseNotes)
  if (!normalizedNotes) {
    throw new Error('Cannot write empty releaseNotes into Windows update manifest')
  }
  const cleanManifest = manifestText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const baseLines = stripTopLevelYamlField(cleanManifest.split('\n'), 'releaseNotes')
  const notesField = formatYamlReleaseNotesField(normalizedNotes)
  const updatedManifest = `${baseLines.join('\n')}\n${notesField}\n`

  const parsed = YAML.parse(updatedManifest)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Updated Windows update manifest did not parse to a YAML object')
  }
  if (parsed.releaseNotes !== normalizedNotes) {
    throw new Error('Updated Windows update manifest failed releaseNotes round-trip verification')
  }
  return updatedManifest
}
