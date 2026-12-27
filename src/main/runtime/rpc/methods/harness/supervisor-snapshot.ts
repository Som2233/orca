// Quiet Supervisor Panel snapshot builder: Q1 Needs-You, Q2 Active Load & Memory Watermarks, Q3 Briefings & CAS (SRC-35).
import { MEMORY_CAPACITY_LIMITS } from '../../../../../shared/memory/three-domain-memory-types'
import { discoverMemoryScopes } from '../../../../memory/dreamer-reconciler'
import { getThreeDomainMemoryStatus } from '../../../../memory/three-domain-memory-service'
import { resolveMemoryRoot } from '../../../../memory/three-domain-memory-root'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { listCasDeliverables } from './deliverables-cas-store'
import {
  listSecurityApprovalsRpc,
  type SecurityApprovalListItem
} from './security-approval-caller-guard'

export type SupervisorActiveLeaseItem = {
  askId: string
  dispatchId: string | null
  targetBot: string
  targetChatId: string
  primarySurfaceKind: string
  surfaceLockKey: string | null
  slaTier: string
  state: string
  slaDeadlineAt: number
  heartbeatAt: number
}

export type SupervisorBriefingItem = {
  intentId: string
  targetChannelAnchor: string
  severity: string
  renderedBody: string
  gateStatus: string
  createdAt: number
}

export type SupervisorMemoryWatermark = {
  scope: string
  indexLines: number
  maxIndexLines: number
  wikiPages: number
  maxWikiPages: number
  overLimit: boolean
}

export type QuietSupervisorSnapshot = {
  pendingApprovals: SecurityApprovalListItem[]
  activeLeases: SupervisorActiveLeaseItem[]
  memoryWatermarks: {
    scopes: SupervisorMemoryWatermark[]
    sharedIndexLines: number
    maxSharedIndexLines: number
    sharedOverLimit: boolean
  }
  coalescedBriefings: SupervisorBriefingItem[]
  casDeliverableCount: number
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Reads Q1/Q2/Q3 supervisor data strictly from SQLite + memory watermarks + deliverables-cas (never `commentOnBotItem`). */
export async function readQuietSupervisorSnapshot(
  db: OrchestrationDb,
  options: { memoryRoot?: string; userDataPath?: string } = {}
): Promise<QuietSupervisorSnapshot> {
  const pendingApprovals = listSecurityApprovalsRpc(db, {
    status: 'pending',
    includeChatless: true,
    limit: 50
  })

  const rawLeases = db.db
    .prepare(
      `SELECT ask_id, dispatch_id, target_bot, target_chat_id, primary_surface_kind,
              surface_lock_key, sla_tier, state, sla_deadline_at, heartbeat_at
       FROM cross_bot_watchdog_leases
       WHERE state IN ('active', 'nudged', 'paused_auth_challenge', 'escalated')
       ORDER BY updated_at DESC
       LIMIT 30`
    )
    .all()

  const activeLeases: SupervisorActiveLeaseItem[] = rawLeases
    .map((row) => ({
      askId: String(row.ask_id ?? ''),
      dispatchId: stringOrNull(row.dispatch_id),
      targetBot: String(row.target_bot ?? ''),
      targetChatId: String(row.target_chat_id ?? ''),
      primarySurfaceKind: String(row.primary_surface_kind ?? 'chat_only'),
      surfaceLockKey: stringOrNull(row.surface_lock_key),
      slaTier: String(row.sla_tier ?? 'routine_ops'),
      state: String(row.state ?? 'active'),
      slaDeadlineAt: Number(row.sla_deadline_at ?? 0),
      heartbeatAt: Number(row.heartbeat_at ?? 0)
    }))
    .filter((lease) => lease.askId.length > 0)

  const rawBriefings = db.db
    .prepare(
      `SELECT intent_id, target_channel_anchor, severity, rendered_body, gate_status, created_at
       FROM outbox_send_intents
       WHERE gate_status IN ('coalesced_l1', 'delivered')
       ORDER BY created_at DESC
       LIMIT 10`
    )
    .all()

  const coalescedBriefings: SupervisorBriefingItem[] = rawBriefings
    .map((row) => ({
      intentId: String(row.intent_id ?? ''),
      targetChannelAnchor: String(row.target_channel_anchor ?? ''),
      severity: String(row.severity ?? 'L1'),
      renderedBody: String(row.rendered_body ?? '').slice(0, 400),
      gateStatus: String(row.gate_status ?? 'coalesced_l1'),
      createdAt: Number(row.created_at ?? 0)
    }))
    .filter((item) => item.intentId.length > 0)

  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: options.memoryRoot })
  const scopes = await discoverMemoryScopes(memoryRoot)
  const scopeWatermarks: SupervisorMemoryWatermark[] = []
  let sharedIndexLines = 0
  let sharedOverLimit = false

  const sharedStatus = await getThreeDomainMemoryStatus({ scope: 'shared' }, { memoryRoot }).catch(
    () => null
  )
  if (sharedStatus) {
    sharedIndexLines = sharedStatus.sharedIndex.lines
    sharedOverLimit = sharedStatus.sharedIndex.overLimit
  }

  for (const scope of scopes.slice(0, 20)) {
    const status = await getThreeDomainMemoryStatus({ scope }, { memoryRoot }).catch(() => null)
    if (!status) {
      continue
    }
    scopeWatermarks.push({
      scope,
      indexLines: status.scopeIndex.lines,
      maxIndexLines: status.scopeIndex.maxLines,
      wikiPages: status.scopeWiki.pages,
      maxWikiPages: status.scopeWiki.maxPages,
      overLimit: status.scopeIndex.overLimit || status.scopeWiki.overLimit
    })
  }

  const cas = await listCasDeliverables({ userDataPath: options.userDataPath, limit: 200 }).catch(
    () => ({ items: [], totalUniqueHashes: 0 })
  )

  return {
    pendingApprovals,
    activeLeases,
    memoryWatermarks: {
      scopes: scopeWatermarks,
      sharedIndexLines,
      maxSharedIndexLines: MEMORY_CAPACITY_LIMITS.SHARED_INDEX_MAX_LINES,
      sharedOverLimit
    },
    coalescedBriefings,
    casDeliverableCount: cas.items.length
  }
}
