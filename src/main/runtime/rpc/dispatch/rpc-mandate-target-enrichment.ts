// DB, token-registry, and bot-ownership enrichment for the RPC mandate gateway (SRC-14).
import type { BotCapabilityMandateTier } from '../../../../shared/bot-capabilities/bot-capabilities-types'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import {
  folderWorkspaceKey,
  isWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  getLatestCallerTokenBindingForSession,
  hasIssuedCallerTokenForOtherBot,
  listIssuedCallerTokenSessionIds
} from './caller-session-token-registry'
import {
  readNonEmptyString,
  sameWorkspaceTarget,
  type GuardableRuntime,
  type ResolvedMandateRequestTarget
} from './rpc-mandate-request-target'

const ACTIVE_LEASE_STATES = `('active', 'nudged', 'paused_auth_challenge', 'escalated', 'interrupted', 'expired')`
const MANDATE_TIER_RANK: Record<BotCapabilityMandateTier, number> = {
  M1_READ_AND_REPORT: 3,
  M2_REVERSIBLE_ROUTINE: 2,
  M3_HIGH_IMPACT_GATED: 1
}

function hasEnabledBotList(
  runtime: GuardableRuntime
): runtime is GuardableRuntime & { bots: NonNullable<GuardableRuntime['bots']> } {
  return Boolean(
    runtime.bots && runtime.bots.enabled?.() !== false && typeof runtime.bots.list === 'function'
  )
}

function resolveBotIdForWorkspace(
  runtime: GuardableRuntime,
  workspaceId: string | null
): string | null {
  if (!workspaceId || !hasEnabledBotList(runtime)) {
    return null
  }
  const bots = runtime.bots.list()
  const bot =
    botOfHomeWorkspace(bots, workspaceId) ??
    (!isWorkspaceKey(workspaceId)
      ? botOfHomeWorkspace(bots, folderWorkspaceKey(workspaceId))
      : null)
  return bot?.id ?? null
}

const VALIDATED_MANDATE_DBS = new WeakSet<object>()

export function hasSqliteDb(db: OrchestrationDb | null | undefined): db is OrchestrationDb {
  if (!db || !db.db || typeof db.db.prepare !== 'function') {
    return false
  }
  if (VALIDATED_MANDATE_DBS.has(db.db)) {
    return true
  }
  try {
    const row = db.db
      .prepare(
        `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cross_bot_watchdog_leases' LIMIT 1`
      )
      .get()
    if (!row) {
      return false
    }
    VALIDATED_MANDATE_DBS.add(db.db)
    return true
  } catch {
    return false
  }
}

export function resolveGuardOrchestrationDb(
  runtime: GuardableRuntime,
  requireDb: boolean
): OrchestrationDb | null {
  if (
    Object.hasOwn(runtime, 'getOrchestrationDb') &&
    typeof runtime.getOrchestrationDb === 'function'
  ) {
    return runtime.getOrchestrationDb()
  }
  if (!requireDb && typeof runtime.getExistingOrchestrationDbForReceipts === 'function') {
    return runtime.getExistingOrchestrationDbForReceipts()
  }
  if (typeof runtime.getOrchestrationDbForReceipts === 'function') {
    return runtime.getOrchestrationDbForReceipts()
  }
  return typeof runtime.getOrchestrationDb === 'function' ? runtime.getOrchestrationDb() : null
}

function listNonTerminalLeaseSessions(
  db: OrchestrationDb
): { sessionId: string; targetBot: string | null }[] {
  const rows = db.db
    .prepare(
      `SELECT DISTINCT orca_session_id, target_bot FROM cross_bot_watchdog_leases
       WHERE orca_session_id IS NOT NULL AND state IN ${ACTIVE_LEASE_STATES}`
    )
    .all()
  return rows.flatMap((row) => {
    const sessionId = readNonEmptyString(row.orca_session_id)
    return sessionId ? [{ sessionId, targetBot: readNonEmptyString(row.target_bot) }] : []
  })
}

export function enrichMandateRequestTarget(
  runtime: GuardableRuntime,
  db: OrchestrationDb | null,
  target: Pick<
    ResolvedMandateRequestTarget,
    'targetSessionIds' | 'scratchFolderNames' | 'targetWorkspaceId'
  >
): { targetSessionIds: readonly string[]; workspaceBotId: string | null } {
  const sessionIds = new Set<string>(target.targetSessionIds)
  const targetWorkspaceId = target.targetWorkspaceId
  const workspaceBotId = resolveBotIdForWorkspace(runtime, targetWorkspaceId)
  if (target.scratchFolderNames.length === 0 && targetWorkspaceId === null) {
    return { targetSessionIds: [...sessionIds], workspaceBotId }
  }
  const issuedSessionIds = listIssuedCallerTokenSessionIds()
  const leasedSessions = hasSqliteDb(db) ? listNonTerminalLeaseSessions(db) : []

  if (target.scratchFolderNames.length > 0) {
    const wanted = new Set(target.scratchFolderNames)
    for (const sid of [...issuedSessionIds, ...leasedSessions.map((l) => l.sessionId)]) {
      if (wanted.has(nativeChatScratchFolderName(sid))) {
        sessionIds.add(sid)
      }
    }
  }

  // Workspace-wide calls (no explicit sessionId, e.g. sleepWorkspace) inherit fencing from every
  // protected session in that workspace; single-session calls keep their own session fencing plus workspaceBotId.
  if (targetWorkspaceId !== null && target.targetSessionIds.length === 0) {
    const store = getStructuredAgentSessionHost()?.deps?.store
    const matchesWorkspace = (sid: string, fallbackBotId: string | null): boolean => {
      const convWs =
        typeof store?.getConversation === 'function'
          ? store.getConversation(sid)?.location?.workspaceId
          : undefined
      return convWs !== undefined
        ? sameWorkspaceTarget(convWs, targetWorkspaceId)
        : workspaceBotId !== null && fallbackBotId === workspaceBotId
    }
    for (const sid of issuedSessionIds) {
      if (matchesWorkspace(sid, getLatestCallerTokenBindingForSession(sid)?.botId ?? null)) {
        sessionIds.add(sid)
      }
    }
    for (const lease of leasedSessions) {
      if (matchesWorkspace(lease.sessionId, lease.targetBot)) {
        sessionIds.add(lease.sessionId)
      }
    }
  }
  return { targetSessionIds: [...sessionIds], workspaceBotId }
}

function findNonTerminalLeaseRow(db: OrchestrationDb, sessionId: string) {
  return db.db
    .prepare(
      `SELECT ask_id, target_bot FROM cross_bot_watchdog_leases
       WHERE orca_session_id = ? AND state IN ${ACTIVE_LEASE_STATES}
       ORDER BY
         CASE state
           WHEN 'paused_auth_challenge' THEN 0
           WHEN 'escalated' THEN 0
           WHEN 'expired' THEN 0
           WHEN 'interrupted' THEN 0
           WHEN 'active' THEN 1
           WHEN 'nudged' THEN 1
           ELSE 2
         END ASC,
         CASE WHEN state IN ('active', 'nudged') AND surface_lock_key IS NOT NULL THEN 0 ELSE 1 END ASC,
         updated_at DESC,
         rowid DESC
       LIMIT 1`
    )
    .get(sessionId)
}

export function findNonTerminalLeaseAskId(db: OrchestrationDb, sessionId: string): string | null {
  return readNonEmptyString(findNonTerminalLeaseRow(db, sessionId)?.ask_id)
}

export function findFirstNonTerminalLeaseAskId(
  db: OrchestrationDb,
  sessionIds: readonly string[]
): string | null {
  for (const sessionId of sessionIds) {
    const askId = findNonTerminalLeaseAskId(db, sessionId)
    if (askId) {
      return askId
    }
  }
  return null
}

export function findAnyNonTerminalLeaseAskId(db: OrchestrationDb): string | null {
  const row = db.db
    .prepare(
      `SELECT ask_id FROM cross_bot_watchdog_leases
       WHERE state IN ${ACTIVE_LEASE_STATES} ORDER BY updated_at DESC LIMIT 1`
    )
    .get()
  return readNonEmptyString(row?.ask_id)
}

export function resolveCandidateBotIds(
  runtime: GuardableRuntime,
  db: OrchestrationDb | null,
  targetSessionIds: readonly string[],
  workspaceBotId: string | null,
  paramBotId: string | null,
  scopeBotId: string | null
): string[] {
  const botIds = new Set<string>()
  const botsEnabled = hasEnabledBotList(runtime)
  for (const sessionId of targetSessionIds) {
    const bot = botsEnabled && runtime.bots ? botOfSession(runtime.bots, sessionId) : null
    const tokenBotId = readNonEmptyString(getLatestCallerTokenBindingForSession(sessionId)?.botId)
    const leaseBotId = hasSqliteDb(db)
      ? readNonEmptyString(findNonTerminalLeaseRow(db, sessionId)?.target_bot)
      : null
    for (const id of [bot?.id, tokenBotId, leaseBotId]) {
      if (id) {
        botIds.add(id)
      }
    }
  }
  for (const extra of [workspaceBotId, paramBotId, scopeBotId]) {
    if (extra) {
      botIds.add(extra)
    }
  }
  return [...botIds]
}

export function selectStrictestBundledBotId(
  db: OrchestrationDb,
  candidateBotIds: readonly string[]
): string | null {
  const store = new BotCapabilityBundleStore(db)
  let bestBotId: string | null = null
  let bestRank = -1
  for (const candidate of candidateBotIds) {
    const bundle = store.getActiveBundle(candidate)
    const rank = bundle ? (MANDATE_TIER_RANK[bundle.policyAndProbes.maxMandateTier] ?? 0) : -1
    if (rank > bestRank) {
      bestRank = rank
      bestBotId = candidate
    }
  }
  return bestBotId
}

export function hasCrossBotTargetForBotShare(
  runtime: GuardableRuntime,
  db: OrchestrationDb | null,
  target: {
    targetSessionIds: readonly string[]
    workspaceBotId: string | null
    paramBotId: string | null
    scopeBotId: string | null
  }
): boolean {
  const scopeBotId = target.scopeBotId
  if (
    !scopeBotId ||
    (target.paramBotId !== null && target.paramBotId !== scopeBotId) ||
    (target.workspaceBotId !== null && target.workspaceBotId !== scopeBotId)
  ) {
    return true
  }
  const botsEnabled = hasEnabledBotList(runtime)
  for (const sessionId of target.targetSessionIds) {
    const sessionBot = botsEnabled && runtime.bots ? botOfSession(runtime.bots, sessionId) : null
    const latestTokenBinding = getLatestCallerTokenBindingForSession(sessionId)
    const hasCrossLease =
      hasSqliteDb(db) &&
      Boolean(
        db.db
          .prepare(
            `SELECT 1 AS hit FROM cross_bot_watchdog_leases
             WHERE orca_session_id = ? AND state IN ${ACTIVE_LEASE_STATES} AND target_bot != ?
             LIMIT 1`
          )
          .get(sessionId, scopeBotId)
      )
    if (
      (sessionBot && sessionBot.id !== scopeBotId) ||
      (latestTokenBinding?.botId && latestTokenBinding.botId !== scopeBotId) ||
      hasIssuedCallerTokenForOtherBot(sessionId, scopeBotId) ||
      hasCrossLease
    ) {
      return true
    }
  }
  return false
}
