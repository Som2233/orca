// Bounded in-memory per-launch caller token store for SRC-14.
import { createHash, randomBytes } from 'node:crypto'
import { OrchestrationError } from '../../orchestration/orchestration-error'

export const ORCA_SESSION_CALLER_TOKEN_ENV = 'ORCA_SESSION_CALLER_TOKEN'

export type SessionCallerTokenBinding = {
  orcaSessionId: string
  processIncarnation: string
  botId: string | null
  askId: string | null
  dispatchId: string | null
  issuedAt: number
}

const MAX_CALLER_TOKENS = 4_096
const callerTokenStore = new Map<string, SessionCallerTokenBinding>()
const rawTokensBySession = new Map<string, Map<string, string>>()

function hashCallerToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex')
}

function deleteRawTokenFromSession(orcaSessionId: string, tokenHash: string): void {
  const sessionTokens = rawTokensBySession.get(orcaSessionId)
  if (!sessionTokens) {
    return
  }
  sessionTokens.delete(tokenHash)
  if (sessionTokens.size === 0) {
    rawTokensBySession.delete(orcaSessionId)
  }
}

export function issueSessionCallerToken(input: {
  orcaSessionId: string
  processIncarnation: string
  botId?: string | null
  askId?: string | null
  dispatchId?: string | null
  now?: number
}): { token: string; tokenHash: string; binding: SessionCallerTokenBinding } {
  const orcaSessionId = input.orcaSessionId.trim()
  if (!orcaSessionId) {
    throw new OrchestrationError(
      'invalid_argument',
      'Orca session id must be a non-empty string when issuing a caller token.'
    )
  }
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashCallerToken(token)
  const binding: SessionCallerTokenBinding = {
    orcaSessionId,
    processIncarnation: input.processIncarnation,
    botId: input.botId ?? null,
    askId: input.askId ?? null,
    dispatchId: input.dispatchId ?? null,
    issuedAt: input.now ?? Date.now()
  }
  if (callerTokenStore.size >= MAX_CALLER_TOKENS) {
    const oldest = callerTokenStore.keys().next().value
    if (oldest !== undefined) {
      const oldestBinding = callerTokenStore.get(oldest)
      callerTokenStore.delete(oldest)
      if (oldestBinding) {
        deleteRawTokenFromSession(oldestBinding.orcaSessionId, oldest)
      }
    }
  }
  callerTokenStore.set(tokenHash, binding)
  let sessionTokens = rawTokensBySession.get(orcaSessionId)
  if (!sessionTokens) {
    sessionTokens = new Map()
    rawTokensBySession.set(orcaSessionId, sessionTokens)
  }
  sessionTokens.set(tokenHash, token)
  return { token, tokenHash, binding }
}

export function hasAnyIssuedCallerToken(): boolean {
  return callerTokenStore.size > 0
}

export function listIssuedCallerTokenSessionIds(): string[] {
  const sessionIds = new Set<string>()
  for (const entry of callerTokenStore.values()) {
    sessionIds.add(entry.orcaSessionId)
  }
  return [...sessionIds]
}

export function hasIssuedCallerTokenForSession(orcaSessionId: string | null | undefined): boolean {
  const trimmed = orcaSessionId?.trim()
  if (!trimmed) {
    return false
  }
  for (const entry of callerTokenStore.values()) {
    if (entry.orcaSessionId === trimmed) {
      return true
    }
  }
  return false
}

export function hasIssuedCallerTokenForOtherBot(
  orcaSessionId: string | null | undefined,
  allowedBotId: string
): boolean {
  const trimmedSessionId = orcaSessionId?.trim()
  const trimmedAllowedBotId = allowedBotId.trim()
  if (!trimmedSessionId || !trimmedAllowedBotId) {
    return false
  }
  for (const entry of callerTokenStore.values()) {
    if (
      entry.orcaSessionId === trimmedSessionId &&
      entry.botId !== null &&
      entry.botId !== trimmedAllowedBotId
    ) {
      return true
    }
  }
  return false
}

export function getLatestCallerTokenBindingForSession(
  orcaSessionId: string | null | undefined
): SessionCallerTokenBinding | null {
  const trimmed = orcaSessionId?.trim()
  if (!trimmed) {
    return null
  }
  let latest: SessionCallerTokenBinding | null = null
  for (const entry of callerTokenStore.values()) {
    if (entry.orcaSessionId === trimmed && (!latest || entry.issuedAt >= latest.issuedAt)) {
      latest = entry
    }
  }
  return latest
}

export function getLatestCallerTokenForSessionLaunch(
  orcaSessionId: string | null | undefined
): string | null {
  const trimmed = orcaSessionId?.trim()
  if (!trimmed) {
    return null
  }
  const sessionTokens = rawTokensBySession.get(trimmed)
  if (!sessionTokens || sessionTokens.size === 0) {
    return null
  }
  const entries = Array.from(sessionTokens.entries())
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const [tokenHash, rawToken] = entries[index]!
    if (callerTokenStore.has(tokenHash)) {
      return rawToken
    }
    sessionTokens.delete(tokenHash)
  }
  if (sessionTokens.size === 0) {
    rawTokensBySession.delete(trimmed)
  }
  return null
}

export function resolveSessionCallerToken(
  rawToken: string | null | undefined
): SessionCallerTokenBinding | null {
  if (!rawToken || typeof rawToken !== 'string') {
    return null
  }
  const trimmed = rawToken.trim()
  if (!trimmed) {
    return null
  }
  return callerTokenStore.get(hashCallerToken(trimmed)) ?? null
}

export function revokeSessionCallerToken(rawToken: string): boolean {
  if (!rawToken) {
    return false
  }
  const trimmed = rawToken.trim()
  if (!trimmed) {
    return false
  }
  const tokenHash = hashCallerToken(trimmed)
  const existing = callerTokenStore.get(tokenHash)
  const deleted = callerTokenStore.delete(tokenHash)
  if (deleted && existing) {
    deleteRawTokenFromSession(existing.orcaSessionId, tokenHash)
  }
  return deleted
}

export function revokeCallerTokensForSession(orcaSessionId: string): number {
  const trimmed = orcaSessionId.trim()
  if (!trimmed) {
    return 0
  }
  let removed = 0
  rawTokensBySession.delete(trimmed)
  for (const [hash, entry] of callerTokenStore.entries()) {
    if (entry.orcaSessionId === trimmed) {
      callerTokenStore.delete(hash)
      removed += 1
    }
  }
  return removed
}

export function clearSessionCallerTokenRegistry(): void {
  callerTokenStore.clear()
  rawTokensBySession.clear()
}
