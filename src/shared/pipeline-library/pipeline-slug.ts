const SAFE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const WINDOWS_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9'
])

export function isValidPipelineSlug(slug: string): boolean {
  return SAFE_SLUG_PATTERN.test(slug) && !WINDOWS_RESERVED_NAMES.has(slug)
}

export function assertSafePipelineSlug(slug: string): string {
  const trimmed = slug.trim()
  if (!isValidPipelineSlug(trimmed)) {
    throw new Error(
      `Invalid pipeline slug "${slug}". Use lowercase ASCII letters, digits, and hyphens.`
    )
  }
  return trimmed
}

export function normalizePipelineSlug(input: string, fallback = 'pipeline'): string {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')

  if (!normalized || WINDOWS_RESERVED_NAMES.has(normalized)) {
    return fallback
  }
  return normalized
}
