// Thin async read-only Antigravity Swarm store: reads ONLY swarm.json, members.json, plan.json,
// bounded view.json (goal/workstreams, <= 64 KB with last-good cache), kill metadata, and worker status tails.
// Retains last-good snapshot across transient concurrent-write locks or partial JSON writes on members.json.

import { join } from 'node:path'
import {
  localSwarmSourceAnchor,
  parseSwarmAnchor,
  parseSwarmMembers,
  parseSwarmPlan,
  parseSwarmViewSummary,
  SWARM_ANCHOR_MAX_BYTES,
  SWARM_MEMBERS_MAX_BYTES,
  SWARM_PLAN_MAX_BYTES,
  SWARM_VIEW_MAX_BYTES
} from '../../shared/antigravity-swarm/antigravity-swarm-parsers'
import {
  computeSwarmStepFailure,
  computeSwarmSystemAttention,
  deriveSwarmMemberStatus
} from '../../shared/antigravity-swarm/antigravity-swarm-transcript-status'
import type {
  AntigravitySwarmReadResult,
  SwarmMember,
  SwarmSnapshot,
  SwarmViewSummary
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import { RacyStatTextCache, type CachedTextReadResult } from './antigravity-swarm-contained-io'
import type { LocatedSwarm } from './antigravity-swarm-locator'
import {
  buildRemoteAnchorSnapshot,
  pickNarratorConvId,
  readSubagentKilled,
  sha256Short,
  summarizeMemberTranscriptStatus
} from './antigravity-swarm-member-status-reader'
import { isValidSwarmConversationId, resolveBrainSubpath } from './antigravity-swarm-paths'

const MAX_VIEW_CACHE_ENTRIES = 64
export const SWARM_DEFAULT_REPLY_BUDGET_BYTES = 2 * 1024 * 1024

type CachedViewEntry = {
  statKey: string
  error: '' | 'invalid' | 'too_large'
  good: { value: SwarmViewSummary; statKey: string } | null
}

export type SwarmTextReader = Pick<RacyStatTextCache, 'read'>

export class AntigravitySwarmStore {
  private readonly textCache: SwarmTextReader
  private readonly viewCache = new Map<string, CachedViewEntry>()
  private readonly lastGoodSnapshots = new Map<string, SwarmSnapshot>()
  private readonly maxViewEntries: number

  constructor(
    limits: { maxTextEntries?: number; maxViewEntries?: number; textReader?: SwarmTextReader } = {}
  ) {
    this.textCache = limits.textReader ?? new RacyStatTextCache(limits.maxTextEntries ?? 256)
    this.maxViewEntries = Math.max(1, limits.maxViewEntries ?? MAX_VIEW_CACHE_ENTRIES)
  }

  private rememberLastGood(key: string, snapshot: SwarmSnapshot): void {
    this.lastGoodSnapshots.delete(key)
    this.lastGoodSnapshots.set(key, snapshot)
    while (this.lastGoodSnapshots.size > this.maxViewEntries) {
      const oldest = this.lastGoodSnapshots.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.lastGoodSnapshots.delete(oldest)
    }
  }

  private fallbackToLastGood(key: string, etag?: string): AntigravitySwarmReadResult {
    const prev = this.lastGoodSnapshots.get(key)
    if (!prev) {
      return { ok: true, status: 'none' }
    }
    if (etag && etag === prev.etag) {
      return { ok: true, status: 'unchanged', etag: prev.etag }
    }
    return { ok: true, status: 'snapshot', etag: prev.etag, snapshot: prev }
  }

  private async readViewWithCache(
    located: LocatedSwarm,
    narratorConvId: string
  ): Promise<{
    view: SwarmViewSummary | null
    error: '' | 'invalid' | 'too_large'
    etagPart: string
  }> {
    const cacheKey = `${located.brainDir}\0${located.swarmRootConvId}`
    let viewPath = join(located.swarmDir, 'view.json')
    let read: CachedTextReadResult = await this.textCache.read(
      located.brainDir,
      viewPath,
      SWARM_VIEW_MAX_BYTES
    )
    if (read.kind === 'missing' && narratorConvId && isValidSwarmConversationId(narratorConvId)) {
      const altPath = resolveBrainSubpath(
        located.brainDir,
        narratorConvId,
        'swarm_view',
        'view.json'
      )
      if (altPath) {
        const altRead = await this.textCache.read(located.brainDir, altPath, SWARM_VIEW_MAX_BYTES)
        if (altRead.kind !== 'missing') {
          viewPath = altPath
          read = altRead
        }
      }
    }
    if (read.kind === 'missing') {
      this.viewCache.delete(cacheKey)
      return { view: null, error: '', etagPart: 'missing' }
    }
    const prev = this.viewCache.get(cacheKey)
    if (read.kind === 'transient') {
      const goodPart = prev?.good ? `good:${prev.good.statKey}` : 'noview'
      return {
        view: prev?.good?.value ?? null,
        error: prev?.error ?? '',
        etagPart: `${prev?.statKey ?? 'transient'}|${prev?.error ?? ''}|${goodPart}`
      }
    }
    const statKey =
      read.kind === 'ok'
        ? `${viewPath}|${read.mtimeMs}:${read.size}:${read.ino}:${read.contentHash}`
        : `${viewPath}|${read.kind}`
    if (prev && prev.statKey === statKey) {
      this.viewCache.delete(cacheKey)
      this.viewCache.set(cacheKey, prev)
      const goodPart = prev.good ? `good:${prev.good.statKey}` : 'noview'
      return {
        view: prev.good?.value ?? null,
        error: prev.error,
        etagPart: `${statKey}|${prev.error}|${goodPart}`
      }
    }
    let error: '' | 'invalid' | 'too_large' = ''
    let good = prev?.good ?? null
    if (read.kind === 'too_large') {
      error = 'too_large'
    } else if (read.kind === 'ok') {
      const parsed = parseSwarmViewSummary(read.text)
      if (parsed.ok) {
        good = { value: parsed.value, statKey }
      } else {
        error = parsed.error
      }
    } else {
      error = 'invalid'
    }
    this.viewCache.delete(cacheKey)
    this.viewCache.set(cacheKey, { statKey, error, good })
    while (this.viewCache.size > this.maxViewEntries) {
      const oldest = this.viewCache.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.viewCache.delete(oldest)
    }
    const goodPart = good ? `good:${good.statKey}` : 'noview'
    return { view: good?.value ?? null, error, etagPart: `${statKey}|${error}|${goodPart}` }
  }

  async readSwarm(
    located: LocatedSwarm,
    options: { etag?: string; maxReplyBytes?: number; now?: number } = {}
  ): Promise<AntigravitySwarmReadResult> {
    const now = options.now ?? Date.now()
    const swarmKey = `${located.brainDir}\0${located.swarmRootConvId}`
    const [anchorRead, membersRead, planRead] = await Promise.all([
      this.textCache.read(
        located.brainDir,
        join(located.swarmDir, 'swarm.json'),
        SWARM_ANCHOR_MAX_BYTES
      ),
      this.textCache.read(
        located.brainDir,
        join(located.swarmDir, 'members.json'),
        SWARM_MEMBERS_MAX_BYTES
      ),
      this.textCache.read(
        located.brainDir,
        join(located.swarmDir, 'plan.json'),
        SWARM_PLAN_MAX_BYTES
      )
    ])
    const sourceAnchor =
      (anchorRead.kind === 'ok'
        ? parseSwarmAnchor(anchorRead.text, located.swarmRootConvId)
        : null) ?? localSwarmSourceAnchor(located.swarmRootConvId)

    // Distinguish genuine ENOENT from transient Windows concurrent-write lock or partial JSON write.
    if (membersRead.kind === 'transient' || membersRead.kind === 'error') {
      return this.fallbackToLastGood(swarmKey, options.etag)
    }
    if (membersRead.kind !== 'ok') {
      this.lastGoodSnapshots.delete(swarmKey)
      if (sourceAnchor.isLocal) {
        return { ok: true, status: 'none' }
      }
      const remoteSnap = buildRemoteAnchorSnapshot(located.swarmRootConvId, sourceAnchor)
      if (options.etag && options.etag === remoteSnap.etag) {
        return { ok: true, status: 'unchanged', etag: remoteSnap.etag }
      }
      return { ok: true, status: 'snapshot', etag: remoteSnap.etag, snapshot: remoteSnap }
    }

    const roster = parseSwarmMembers(membersRead.text)
    if (!roster) {
      return this.fallbackToLastGood(swarmKey, options.etag)
    }

    const rosterMembers = Object.values(roster.members)
    await Promise.all(
      rosterMembers.map(async (member) => {
        if (!member.killed && member.role !== 'coordinator' && member.conversationId) {
          if (
            await readSubagentKilled(
              this.textCache,
              located.brainDir,
              located.swarmRootConvId,
              member.conversationId
            )
          ) {
            member.killed = true
          }
        }
      })
    )

    const plan = planRead.kind === 'ok' ? parseSwarmPlan(planRead.text) : null
    const narratorConvId = pickNarratorConvId(roster)
    const [viewState, memberDetails] = await Promise.all([
      this.readViewWithCache(located, narratorConvId),
      Promise.all(
        rosterMembers.map(async (m) => ({
          m,
          ...(await summarizeMemberTranscriptStatus(located.brainDir, m.conversationId))
        }))
      )
    ])

    const trKeys: string[] = []
    const members: SwarmMember[] = []
    for (const { m, summary, key } of memberDetails) {
      trKeys.push(`${m.name}:${key}:${m.killed ? 1 : 0}`)
      const status = deriveSwarmMemberStatus(m, summary)
      const failure = computeSwarmStepFailure(summary, now)
      members.push({
        name: m.name,
        conversationId: m.conversationId,
        model: m.model,
        role: m.role,
        roleWorker: m.roleWorker,
        wakeMode: m.wakeMode,
        status,
        killed: m.killed,
        waitSince: m.waitSince,
        ...(summary?.approvalPending ? { approvalPending: true } : {}),
        ...(summary?.background ? { background: true } : {}),
        replied: Boolean(summary?.replied),
        replyAsk: summary?.replyAsk ?? '',
        failure,
        transcriptMtime: summary?.mtime ?? 0
      })
    }
    members.sort(
      (a, b) =>
        (a.role === 'coordinator' ? 0 : 1) - (b.role === 'coordinator' ? 0 : 1) ||
        a.name.localeCompare(b.name)
    )

    const systemAttention = computeSwarmSystemAttention(members, now)
    const etag = sha256Short(
      [
        located.swarmRootConvId,
        membersRead.mtimeMs,
        membersRead.size,
        membersRead.contentHash,
        trKeys.join(','),
        viewState.etagPart,
        planRead.kind === 'ok'
          ? `${planRead.mtimeMs}:${planRead.size}:${planRead.contentHash}`
          : 'noplan',
        systemAttention.map((a) => `${a.id}:${a.detail}:${a.reasonCode ?? ''}`).join(',')
      ].join('|')
    )

    const snapshot: SwarmSnapshot = {
      id: located.swarmRootConvId,
      title: roster.title,
      sourceAnchor,
      etag,
      members,
      plan,
      view: viewState.view,
      viewError: viewState.error,
      systemAttention
    }
    this.rememberLastGood(swarmKey, snapshot)

    if (options.etag && options.etag === etag) {
      return { ok: true, status: 'unchanged', etag }
    }

    const result: AntigravitySwarmReadResult = { ok: true, status: 'snapshot', etag, snapshot }
    const maxBytes = options.maxReplyBytes ?? SWARM_DEFAULT_REPLY_BUDGET_BYTES
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > maxBytes) {
      return { ok: false, error: 'unavailable' }
    }
    return result
  }
}

export const antigravitySwarmStore = new AntigravitySwarmStore()
