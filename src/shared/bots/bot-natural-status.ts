// Natural-language status sanitization and classification for bot sidebar rows, headers, and active work cards.

export type SubBotLiveStateKind = 'auth_challenge' | 'working' | 'idle'

export type SubBotNaturalStatus = {
  kind: SubBotLiveStateKind
  /** Clean natural-language task title when working, or null when idle / auth_challenge / unsanitizable. */
  taskTitle: string | null
  /** Clean natural-language progress note, never containing raw shell commands or tool strings. */
  progressText: string | null
}

const RAW_COMMAND_PREFIX_PATTERN =
  /^(?:\$ ?|>\s*|bash\s*:|sh\s*:|zsh\s*:|pwsh\s*:|powershell\s*:|cmd(?:\.exe)?\s*:|exec\s*:|shell\s*:|run_command\s*:|tool_call\s*:|mcp\s*:|call\s*:)/i

const RAW_SHELL_INVOCATION_PATTERN =
  /^(?:cd|ls|dir|cat|echo|rm|cp|mv|mkdir|chmod|chown|grep|rg|find|sed|awk|curl|wget|git|pnpm|npm|npx|yarn|bun|node|deno|python3?|pip3?|uv|cargo|go|make|cmake|docker|kubectl|ssh|scp|tar|unzip|vitest|jest|tsc|oxlint|eslint|Set-Location|Get-ChildItem|Select-String|Get-Content)\b/i

const RAW_SHELL_CHAIN_PATTERN =
  /(?:\s&&\s|\s\|\|\s|\s\|\s|;\s*(?:cd|git|pnpm|npm|node|python|rg|echo|Set-Location)\b|\$\([^)]+\)|`[^`]{6,}`)/i

const ABSOLUTE_PATH_PATTERN =
  /(?:[A-Za-z]:\\[^\s]+|\/(?:Users|home|var|tmp|etc|opt|usr|Volumes)\/[^\s]+)/

const RAW_JSON_OR_CODE_PATTERN =
  /^(?:\{[\s\S]*\}|\[[\s\S]*\]|```|function\s+\w+|const\s+\w+\s*=|import\s+)/

const INTERNAL_JARGON_REPLACEMENTS: readonly (readonly [RegExp, string])[] = [
  [/\bpaused_auth_challenge\b/gi, ''],
  [/\bauth_challenge\b/gi, ''],
  [/\b2FA\s*冻锁/gi, ''],
  [/\bstep1_passed\b/gi, ''],
  [/\bm1\s*探针(?:通过|已通过)?/gi, ''],
  [/\bm2\s*盲审(?:通过|已通过)?/gi, ''],
  [/\b4k\s*防火墙(?:已摘要)?/gi, ''],
  [/\bdispatch:[A-Za-z0-9_-]+\b/gi, ''],
  [/\bask_[A-Za-z0-9_-]+\b/gi, ''],
  [/\borca_session_id:[A-Za-z0-9_-]+\b/gi, ''],
  [/\bORCA_SESSION_ID:[A-Za-z0-9_-]+\b/gi, '']
]

/** True when a status string looks like a raw shell command, CLI tool invocation, file path dump, or JSON blob. */
export function isRawCommandOrToolString(raw: string): boolean {
  const text = raw.trim()
  if (!text) {
    return false
  }
  if (
    RAW_COMMAND_PREFIX_PATTERN.test(text) ||
    RAW_SHELL_INVOCATION_PATTERN.test(text) ||
    RAW_SHELL_CHAIN_PATTERN.test(text) ||
    RAW_JSON_OR_CODE_PATTERN.test(text)
  ) {
    return true
  }
  if (ABSOLUTE_PATH_PATTERN.test(text)) {
    const stripped = text.replace(new RegExp(ABSOLUTE_PATH_PATTERN.source, 'g'), '').trim()
    // If removing paths leaves almost nothing meaningful, treat the whole string as raw command output.
    if (stripped.length < 4) {
      return true
    }
  }
  // Common CLI flag density heuristic (e.g. "--foo bar --baz qux").
  const cliFlagMatches = text.match(/\s--?[a-zA-Z][a-zA-Z0-9_-]*/g)
  if (cliFlagMatches && cliFlagMatches.length >= 2) {
    return true
  }
  return false
}

/**
 * Converts a raw task subject, status snippet, or progress line into safe, concise natural language.
 * Returns null if the input is empty or purely a raw shell/tool command.
 */
export function sanitizeBotTaskText(raw: string | null | undefined, maxLength = 72): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith('```') && !line.startsWith('────')) ?? ''
  if (!firstLine) {
    return null
  }
  // Strip common markdown heading/bullet prefixes.
  let cleaned = firstLine
    .replace(/^#+\s*/, '')
    .replace(/^[-*•]\s*/, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim()

  if (!cleaned || isRawCommandOrToolString(cleaned)) {
    return null
  }

  for (const [pattern, replacement] of INTERNAL_JARGON_REPLACEMENTS) {
    cleaned = cleaned.replace(pattern, replacement)
  }
  // Remove embedded absolute paths without dropping surrounding human sentence.
  cleaned = cleaned
    .replace(new RegExp(ABSOLUTE_PATH_PATTERN.source, 'g'), '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[:：\-·\s]+|[:：\-·\s]+$/g, '')
    .trim()

  if (!cleaned || isRawCommandOrToolString(cleaned)) {
    return null
  }
  if (cleaned.length > maxLength) {
    return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
  }
  return cleaned
}

/** Classifies a sub-bot's real-time state into auth_challenge, working, or idle with sanitized copy. */
export function classifySubBotLiveState(input: {
  hasAuthChallenge: boolean
  activeTaskTitles?: readonly (string | null | undefined)[]
  liveProgressText?: string | null
  isWorkingFallback?: boolean
}): SubBotNaturalStatus {
  if (input.hasAuthChallenge) {
    return {
      kind: 'auth_challenge',
      taskTitle: null,
      progressText: null
    }
  }
  const sanitizedTitles = (input.activeTaskTitles ?? [])
    .map((title) => sanitizeBotTaskText(title))
    .filter((title): title is string => title !== null)
  const sanitizedProgress = sanitizeBotTaskText(input.liveProgressText)
  if (sanitizedTitles.length > 0 || input.isWorkingFallback) {
    return {
      kind: 'working',
      taskTitle: sanitizedTitles[0] ?? sanitizedProgress ?? null,
      progressText: sanitizedProgress
    }
  }
  return {
    kind: 'idle',
    taskTitle: null,
    progressText: null
  }
}
