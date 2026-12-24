import { CLI_COMMAND_NAME_PATTERN, VAULT_SKILL_ID_PATTERN } from './bot-capabilities-types'

export {
  clampSkillSummaryText,
  isValidSkillSummaryKey,
  isValidSkillSummaryText,
  normalizeSkillSummaryKey,
  resolveSkillSummary,
  sanitizeSkillSummaryKey,
  sanitizeSkillSummaryText
} from './skill-summary-sanitizers'

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const SENSITIVE_KEY_PATTERN =
  /(?:^|[_-])(?:token|api[_-]?key|apikey|key|secret|access[_-]?token|refresh[_-]?token|auth|password|passwd|pwd|bearer|client[_-]?secret|private[_-]?key|sig|signature|session|cookie|credential|pat)$/i
const SENSITIVE_ENV_KEY_PATTERN =
  /(?:TOKEN|API_?KEY|SECRET|PASS(?:WORD|WD)?|AUTH|CREDENTIAL|COOKIE|BEARER|PRIVATE_?KEY)/i
const CLI_SECRET_FLAG_NAMES =
  'token|api-key|apikey|api_key|key|secret|password|passwd|auth|bearer|access-token|access_token|client-secret|client_secret'
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-?]*[ -/]*[@-~]`, 'g')

export function isValidCliCommandName(command: string): boolean {
  if (!CLI_COMMAND_NAME_PATTERN.test(command)) {
    return false
  }
  if (command === '.' || command === '..' || command.startsWith('-') || command.includes('..')) {
    return false
  }
  return true
}

export function isValidVaultSkillId(skillId: string): boolean {
  if (!VAULT_SKILL_ID_PATTERN.test(skillId)) {
    return false
  }
  if (
    skillId === '.' ||
    skillId === '..' ||
    skillId.includes('..') ||
    skillId.endsWith('.') ||
    skillId.endsWith(' ')
  ) {
    return false
  }
  if (WINDOWS_RESERVED_NAME.test(skillId)) {
    return false
  }
  return true
}

const DISALLOWED_VERSION_ARG_PATTERN = /^(?:-(?:e|c)(?:=|$)|--(?:eval|command)(?:=|$))/i

export function isValidCliVersionArgs(args: readonly string[]): boolean {
  if (args.length === 0 || args.length > 4) {
    return false
  }
  return args.every(
    (arg) =>
      typeof arg === 'string' &&
      arg.length > 0 &&
      arg.length <= 64 &&
      !/[\0\r\n]/.test(arg) &&
      !DISALLOWED_VERSION_ARG_PATTERN.test(arg.trim())
  )
}

function sanitizeUrlSecrets(raw: string): string {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return raw
    }
    let changed = false
    if (parsed.username || parsed.password) {
      parsed.username = '[redacted]'
      parsed.password = ''
      changed = true
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        parsed.searchParams.set(key, '[redacted]')
        changed = true
      }
    }
    if (!changed) {
      return raw
    }
    return parsed.toString().replace(/%5Bredacted%5D/gi, '[redacted]')
  } catch {
    return raw
  }
}

/** Redacts URL query secrets, userinfo, CLI secret flags, auth headers, and inline secret env vars. */
export function sanitizeMcpDetail(detail: string): string {
  if (!detail) {
    return ''
  }
  let value = detail.replace(/https?:\/\/[^\s'"]+/gi, (match) => sanitizeUrlSecrets(match))

  // Authorization header values (quoted or bare)
  value = value.replace(
    /(Authorization\s*:\s*)(?:(?:Bearer|Basic|Token)\s+)?[^\s'",;]+/gi,
    '$1[redacted]'
  )

  // CLI flag secrets: --token=value or --token value (quoted or bare)
  const flagEquals = new RegExp(`(--(?:${CLI_SECRET_FLAG_NAMES})=)(?:"[^"]*"|'[^']*'|\\S+)`, 'gi')
  value = value.replace(flagEquals, '$1[redacted]')

  const flagSpace = new RegExp(`(--(?:${CLI_SECRET_FLAG_NAMES})\\s+)(?:"[^"]*"|'[^']*'|\\S+)`, 'gi')
  value = value.replace(flagSpace, '$1[redacted]')

  // Inline KEY=VALUE environment assignments with sensitive names (must start at token boundary)
  value = value.replace(
    /(^|\s)([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g,
    (full, prefix: string, key: string) =>
      SENSITIVE_ENV_KEY_PATTERN.test(key) ? `${prefix}${key}=[redacted]` : full
  )

  return value
}

/** Strips ANSI escapes, picks the first non-empty line, redacts secrets, and bounds length. */
export function sanitizeCliVersionOutput(raw: string, maxLength = 120): string | null {
  const cleaned = raw.replace(ANSI_ESCAPE_PATTERN, '').replace(/\r\n?/g, '\n')
  const firstLine = cleaned
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!firstLine) {
    return null
  }
  const redacted = sanitizeMcpDetail(firstLine).replace(/\s+/g, ' ').trim()
  if (!redacted) {
    return null
  }
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength - 1)}…` : redacted
}

const FRONTMATTER_BLOCK = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

function stripSimpleQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/** Extracts validated CLI command hints from SKILL.md `cli` / `requires_cli` frontmatter fields. */
export function parseSkillFrontmatterCliHints(markdown: string): string[] {
  const match = FRONTMATTER_BLOCK.exec(markdown)
  if (!match) {
    return []
  }
  const lines = match[1].replace(/\r\n?/g, '\n').split('\n')
  const rawValues: string[] = []
  let index = 0
  while (index < lines.length) {
    const field = /^(cli|requires_cli)\s*:\s*(.*)$/i.exec(lines[index])
    if (!field) {
      index += 1
      continue
    }
    const inline = field[2].trim()
    if (inline.length > 0 && !inline.startsWith('#')) {
      const unwrapped =
        inline.startsWith('[') && inline.endsWith(']') ? inline.slice(1, -1) : inline
      for (const piece of unwrapped.split(/[\s,]+/)) {
        const cleaned = stripSimpleQuotes(piece)
        if (cleaned) {
          rawValues.push(cleaned)
        }
      }
      index += 1
      continue
    }
    index += 1
    while (index < lines.length) {
      const item = /^\s*-\s*(.+?)\s*$/.exec(lines[index])
      if (!item) {
        if (/^\s*(?:#.*)?$/.test(lines[index])) {
          index += 1
          continue
        }
        break
      }
      const cleaned = stripSimpleQuotes(item[1])
      if (cleaned) {
        rawValues.push(cleaned)
      }
      index += 1
    }
  }
  const seen = new Set<string>()
  const valid: string[] = []
  for (const candidate of rawValues) {
    if (isValidCliCommandName(candidate) && !seen.has(candidate)) {
      seen.add(candidate)
      valid.push(candidate)
    }
  }
  return valid
}

/** Normalizes filesystem paths for cross-platform (especially Windows Antigravity) skill dedup. */
export function normalizePathForSkillDedup(
  rawPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  let normalized = rawPath.trim()
  if (normalized.startsWith('\\\\?\\')) {
    normalized = normalized.slice(4)
  }
  normalized = normalized.replace(/\\/g, '/').replace(/\/+$/, '')
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function isPathEqualOrUnder(
  candidatePath: string,
  rootPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const candidate = normalizePathForSkillDedup(candidatePath, platform)
  const root = normalizePathForSkillDedup(rootPath, platform)
  if (!candidate || !root) {
    return false
  }
  return candidate === root || candidate.startsWith(`${root}/`)
}
