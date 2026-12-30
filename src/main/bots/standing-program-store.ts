import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isBotPrimary } from '#shared/bots/bot-primary'
import {
  StandingProgramManifestSchema,
  type ProgramLifecyclePhase,
  type StandingProgramManifest
} from '#shared/programs/standing-program-types'
import {
  assertAllowedMountPaths,
  computeCanonicalPayloadDigest
} from '../bot-capabilities/mount-path-policy'
import {
  assertSecurityApprovalApproved,
  insertPendingSecurityApproval,
  readSecurityApprovalRow
} from '../bot-capabilities/security-approval-verification'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import {
  exportReadOnlyProgramMirror,
  extractManifestFromDecisionCard,
  parseProgramManifestDbRow,
  toProgramRecord,
  VALID_PROGRAM_PHASE_TRANSITIONS,
  type StandingProgramProposeResult,
  type StandingProgramRecord
} from './standing-program-mirror'

export {
  controlPlaneProgramMirrorPath,
  type StandingProgramProposeResult,
  type StandingProgramRecord
} from './standing-program-mirror'

const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000
const PROGRAM_SELECT_COLUMNS =
  'program_id, scope_tag, scope_key, mounts_ref_json, parent_item_number, phase, observe_started_at, observe_min_days, manifest_json, approved_by_owner_at, updated_at'

export type StandingProgramStoreOptions = {
  userDataPath?: string
  homeDir?: string
  platform?: NodeJS.Platform
  now?: () => number
}

export class StandingProgramStore {
  private readonly userDataPath: string
  private readonly homeDir: string
  private readonly platform: NodeJS.Platform
  private readonly now: () => number

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    options: StandingProgramStoreOptions = {}
  ) {
    this.userDataPath = options.userDataPath ?? getProfileUserDataPath()
    this.homeDir = options.homeDir ?? homedir()
    this.platform = options.platform ?? process.platform
    this.now = options.now ?? Date.now
  }

  getProgram(programId: string): StandingProgramRecord | null {
    const raw = this.orchestrationDb.db
      .prepare(`SELECT ${PROGRAM_SELECT_COLUMNS} FROM program_manifests WHERE program_id = ?`)
      .get(programId)
    const row = parseProgramManifestDbRow(raw)
    return row ? toProgramRecord(row) : null
  }

  listPrograms(filter?: {
    scopeKey?: string
    phase?: ProgramLifecyclePhase
  }): StandingProgramRecord[] {
    const clauses: string[] = []
    const params: string[] = []
    if (filter?.scopeKey) {
      clauses.push('scope_key = ?')
      params.push(filter.scopeKey)
    }
    if (filter?.phase) {
      clauses.push('phase = ?')
      params.push(filter.phase)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rawRows = this.orchestrationDb.db
      .prepare(
        `SELECT ${PROGRAM_SELECT_COLUMNS} FROM program_manifests ${where} ORDER BY updated_at DESC, program_id ASC`
      )
      .all(...params)
    return rawRows.flatMap((raw) => {
      const row = parseProgramManifestDbRow(raw)
      return row ? [toProgramRecord(row)] : []
    })
  }

  async proposeStandingProgram(input: {
    manifest: StandingProgramManifest
    callerBot?: { readonly id: string; readonly hostId?: string } | null
    primaryBotId?: string | null
    allowOwnerDirect?: boolean
    originSessionId?: string | null
    originMessageId?: string | null
    ttlMs?: number
  }): Promise<StandingProgramProposeResult> {
    if (input.callerBot) {
      if (!isBotPrimary(input.primaryBotId, input.callerBot)) {
        throw new OrchestrationError(
          'primary_bot_required',
          'Only the designated primary bot may propose a standing program.'
        )
      }
    } else if (!input.allowOwnerDirect) {
      throw new OrchestrationError(
        'primary_bot_required',
        'A standing program proposal requires the primary bot or an authorized owner caller.'
      )
    }
    const parsed = StandingProgramManifestSchema.safeParse(input.manifest)
    if (!parsed.success) {
      throw new OrchestrationError(
        'invalid_program_manifest',
        parsed.error.issues[0]?.message ?? 'Invalid StandingProgramManifest payload.'
      )
    }
    const manifest = parsed.data
    await assertAllowedMountPaths(manifest.mountsRef, {
      homeDir: this.homeDir,
      userDataPath: this.userDataPath,
      platform: this.platform
    })
    const payloadDigest = computeCanonicalPayloadDigest(manifest)
    const nowMs = this.now()
    const expiresAt = nowMs + (input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS)
    const approvalId = `apr_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const decisionCardJson = JSON.stringify({
      kind: 'standing_program_activate',
      programId: manifest.programId,
      title: manifest.title,
      scopeTag: manifest.scopeTag,
      scopeKey: manifest.scopeKey,
      payloadDigest,
      manifest
    })
    runLifecycleWriteTransaction(this.orchestrationDb.db, 'propose_standing_program', () => {
      insertPendingSecurityApproval(this.orchestrationDb, {
        approvalId,
        approvalKind: 'standing_program_activate',
        targetRefId: manifest.programId,
        payloadDigest,
        decisionCardJson,
        originSessionId: input.originSessionId,
        originMessageId: input.originMessageId,
        expiresAt,
        createdAt: nowMs
      })
    })
    return {
      programId: manifest.programId,
      approvalId,
      payloadDigest,
      status: 'pending_owner_approval',
      expiresAt
    }
  }

  async activateApprovedProgram(input: { approvalId: string }): Promise<StandingProgramRecord> {
    const preApproval = readSecurityApprovalRow(
      this.orchestrationDb,
      input.approvalId,
      'standing_program_activate'
    )
    const preManifest = extractManifestFromDecisionCard(preApproval.decision_card_json)
    await assertAllowedMountPaths(preManifest.mountsRef, {
      homeDir: this.homeDir,
      userDataPath: this.userDataPath,
      platform: this.platform
    })
    const nowMs = this.now()
    const isoNow = new Date(nowMs).toISOString()
    const db = this.orchestrationDb.db
    const record = runLifecycleWriteTransaction(db, 'activate_standing_program', () => {
      const approval = readSecurityApprovalRow(
        this.orchestrationDb,
        input.approvalId,
        'standing_program_activate'
      )
      const manifest = extractManifestFromDecisionCard(approval.decision_card_json)
      assertSecurityApprovalApproved(approval, nowMs, computeCanonicalPayloadDigest(manifest))
      const observeStartedAt =
        manifest.phase === 'observe'
          ? (manifest.observeStartedAt ?? isoNow)
          : (manifest.observeStartedAt ?? null)
      const persisted: StandingProgramManifest = { ...manifest, observeStartedAt }
      db.prepare(
        `INSERT INTO program_manifests (
           program_id, scope_tag, scope_key, mounts_ref_json, parent_item_number,
           phase, observe_started_at, observe_min_days, manifest_json, approved_by_owner_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           scope_tag = excluded.scope_tag, scope_key = excluded.scope_key,
           mounts_ref_json = excluded.mounts_ref_json, parent_item_number = excluded.parent_item_number,
           phase = excluded.phase, observe_started_at = excluded.observe_started_at,
           observe_min_days = excluded.observe_min_days, manifest_json = excluded.manifest_json,
           approved_by_owner_at = excluded.approved_by_owner_at, updated_at = excluded.updated_at`
      ).run(
        persisted.programId,
        persisted.scopeTag,
        persisted.scopeKey,
        JSON.stringify(persisted.mountsRef),
        persisted.parentItemNumber,
        persisted.phase,
        observeStartedAt,
        persisted.observeMinDays,
        JSON.stringify(persisted),
        isoNow,
        isoNow
      )
      return { manifest: persisted, approvedByOwnerAt: isoNow, updatedAt: isoNow }
    })
    await exportReadOnlyProgramMirror(record, this.userDataPath, () =>
      this.getProgram(record.manifest.programId)
    )
    return record
  }

  async transitionPhase(
    programId: string,
    nextPhase: ProgramLifecyclePhase
  ): Promise<StandingProgramRecord> {
    const db = this.orchestrationDb.db
    const isoNow = new Date(this.now()).toISOString()
    const updatedRecord = runLifecycleWriteTransaction(
      db,
      'transition_standing_program_phase',
      () => {
        const existing = this.getProgram(programId)
        if (!existing) {
          throw new OrchestrationError(
            'program_not_found',
            `Standing program ${programId} was not found.`
          )
        }
        if (!VALID_PROGRAM_PHASE_TRANSITIONS[existing.manifest.phase].includes(nextPhase)) {
          throw new OrchestrationError(
            'invalid_program_phase_transition',
            `Standing program ${programId} cannot transition from ${existing.manifest.phase} to ${nextPhase}.`
          )
        }
        const observeStartedAt =
          nextPhase === 'observe'
            ? existing.manifest.phase !== 'observe'
              ? isoNow
              : (existing.manifest.observeStartedAt ?? isoNow)
            : (existing.manifest.observeStartedAt ?? null)
        const nextManifest: StandingProgramManifest = {
          ...existing.manifest,
          phase: nextPhase,
          observeStartedAt
        }
        db.prepare(
          'UPDATE program_manifests SET phase = ?, observe_started_at = ?, manifest_json = ?, updated_at = ? WHERE program_id = ?'
        ).run(nextPhase, observeStartedAt, JSON.stringify(nextManifest), isoNow, programId)
        return {
          manifest: nextManifest,
          approvedByOwnerAt: existing.approvedByOwnerAt,
          updatedAt: isoNow
        }
      }
    )
    await exportReadOnlyProgramMirror(updatedRecord, this.userDataPath, () =>
      this.getProgram(programId)
    )
    return updatedRecord
  }
}
