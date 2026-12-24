import { MAX_SKILL_SUMMARY_KEY_LENGTH, MAX_SKILL_SUMMARY_LENGTH } from './bot-capabilities-types'

const RESERVED_SUMMARY_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function hasDisallowedControlChar(value: string, allowTab: boolean): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (allowTab && code === 0x09) {
      continue
    }
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

function stripDisallowedControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 0x09 || (code >= 0x20 && code !== 0x7f)) {
      out += value[i]
    }
  }
  return out
}

export function normalizeSkillSummaryKey(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidSkillSummaryKey(raw: string): boolean {
  const normalized = normalizeSkillSummaryKey(raw)
  return (
    normalized.length > 0 &&
    normalized.length <= MAX_SKILL_SUMMARY_KEY_LENGTH &&
    !RESERVED_SUMMARY_KEYS.has(normalized) &&
    !hasDisallowedControlChar(normalized, false)
  )
}

export function sanitizeSkillSummaryKey(raw: string): string {
  const normalized = normalizeSkillSummaryKey(raw)
  if (!normalized) {
    throw new Error('Skill summary key cannot be empty.')
  }
  if (normalized.length > MAX_SKILL_SUMMARY_KEY_LENGTH) {
    throw new Error(`Skill summary key must be at most ${MAX_SKILL_SUMMARY_KEY_LENGTH} characters.`)
  }
  if (RESERVED_SUMMARY_KEYS.has(normalized)) {
    throw new Error(`Skill summary key "${normalized}" is reserved.`)
  }
  if (hasDisallowedControlChar(normalized, false)) {
    throw new Error('Skill summary key cannot contain control characters.')
  }
  return normalized
}

export function isValidSkillSummaryText(raw: string): boolean {
  const cleaned = raw.replace(/[\r\n]+/g, ' ').trim()
  const codePointLength = Array.from(cleaned).length
  return (
    codePointLength > 0 &&
    codePointLength <= MAX_SKILL_SUMMARY_LENGTH &&
    !hasDisallowedControlChar(cleaned, true)
  )
}

export function sanitizeSkillSummaryText(raw: string): string {
  const cleaned = raw.replace(/[\r\n]+/g, ' ').trim()
  const codePointLength = Array.from(cleaned).length
  if (codePointLength === 0) {
    throw new Error('Skill summary cannot be empty.')
  }
  if (hasDisallowedControlChar(cleaned, true)) {
    throw new Error('Skill summary cannot contain control characters.')
  }
  if (codePointLength > MAX_SKILL_SUMMARY_LENGTH) {
    throw new Error(`Skill summary must be at most ${MAX_SKILL_SUMMARY_LENGTH} characters.`)
  }
  return cleaned
}

/** Defensively sanitizes and clamps stored skill summaries by Unicode code points when reading. */
export function clampSkillSummaryText(raw: string): string | null {
  const cleaned = stripDisallowedControlChars(raw.replace(/[\r\n]+/g, ' ')).trim()
  if (!cleaned) {
    return null
  }
  const codePoints = Array.from(cleaned)
  const clamped =
    codePoints.length > MAX_SKILL_SUMMARY_LENGTH
      ? codePoints.slice(0, MAX_SKILL_SUMMARY_LENGTH).join('').trim()
      : cleaned
  return clamped.length > 0 ? clamped : null
}

/** Resolves panel-only short summary: exact normalized skill.id first, then normalized skill.name. */
export function resolveSkillSummary(
  summaries: Readonly<Record<string, string>>,
  target: { id: string; name: string }
): { shortDescription?: string; matchedSummaryKey?: string } {
  const idKey = normalizeSkillSummaryKey(target.id)
  if (isValidSkillSummaryKey(idKey) && Object.hasOwn(summaries, idKey)) {
    const value = clampSkillSummaryText(summaries[idKey])
    if (value) {
      return { shortDescription: value, matchedSummaryKey: idKey }
    }
  }
  const nameKey = normalizeSkillSummaryKey(target.name)
  if (isValidSkillSummaryKey(nameKey) && Object.hasOwn(summaries, nameKey)) {
    const value = clampSkillSummaryText(summaries[nameKey])
    if (value) {
      return { shortDescription: value, matchedSummaryKey: nameKey }
    }
  }
  return {}
}
