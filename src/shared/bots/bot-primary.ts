export const LOCAL_BOT_HOST_PREFIX = 'local/'

/**
 * Normalizes persisted or untrusted input into canonical primaryBotId:
 * - null / undefined / non-string / blank / "local/" -> null
 * - "local/<botId>" -> "<botId>" (canonical bare ID for local host, matching bots.list & CLI)
 * - "<botId>" -> "<botId>"
 * - "runtime:<envId>/<botId>" -> "runtime:<envId>/<botId>" (preserves paired remote server scope)
 */
export function normalizePrimaryBotId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.startsWith(LOCAL_BOT_HOST_PREFIX)) {
    const bare = trimmed.slice(LOCAL_BOT_HOST_PREFIX.length).trim()
    return bare.length > 0 ? bare : null
  }
  return trimmed
}

/** Converts a Bot or BotRef into its canonical persisted primaryBotId. */
export function toPrimaryBotId(bot: { readonly id: string; readonly hostId?: string }): string {
  const id = bot.id.trim()
  if (!id) {
    return ''
  }
  if (!bot.hostId || bot.hostId === 'local') {
    return id
  }
  return `${bot.hostId}/${id}`
}

/** Converts canonical primaryBotId into the sidebar row entryKey (`${hostId}/${botId}`). */
export function primaryBotEntryKey(primaryBotId: string | null | undefined): string | null {
  const normalized = normalizePrimaryBotId(primaryBotId)
  if (!normalized) {
    return null
  }
  return normalized.includes('/') ? normalized : `${LOCAL_BOT_HOST_PREFIX}${normalized}`
}

export function isBotPrimary(
  primaryBotId: string | null | undefined,
  bot: { readonly id: string; readonly hostId?: string }
): boolean {
  const normalized = normalizePrimaryBotId(primaryBotId)
  return normalized !== null && normalized === toPrimaryBotId(bot)
}

export function resolvePrimaryBot<B extends { readonly id: string; readonly hostId?: string }>(
  bots: readonly B[],
  primaryBotId: string | null | undefined
): B | null {
  const normalized = normalizePrimaryBotId(primaryBotId)
  if (!normalized) {
    return null
  }
  return bots.find((bot) => toPrimaryBotId(bot) === normalized) ?? null
}

/** Lifts the matching primary bot entry (by sidebar entry.id) to slot 0; zero-state passthrough when absent. */
export function partitionPrimaryBotEntry<E extends { readonly id: string }>(
  entries: readonly E[],
  primaryBotId: string | null | undefined
): { primary: E | null; rest: E[] } {
  const targetEntryKey = primaryBotEntryKey(primaryBotId)
  if (!targetEntryKey || entries.length === 0) {
    return { primary: null, rest: [...entries] }
  }
  const index = entries.findIndex((entry) => entry.id === targetEntryKey)
  if (index === -1) {
    return { primary: null, rest: [...entries] }
  }
  return {
    primary: entries[index]!,
    rest: [...entries.slice(0, index), ...entries.slice(index + 1)]
  }
}
