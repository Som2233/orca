import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type {
  BotCapabilitiesBundleProposeResult,
  BotCapabilityBundle,
  BotCapabilityBundleRecord,
  BotCapabilitySlaTier
} from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleSchema } from '#shared/rpc-contract/bot-capabilities-params'
import { readBotCliAllowlist } from '../cli-tools/bot-cli-allowlist-store'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { readBotSkillMounts } from './skill-vault-store'
import { assertAllowedMountPaths, computeCanonicalPayloadDigest } from './mount-path-policy'
import {
  assertSecurityApprovalApproved,
  insertPendingSecurityApproval,
  readSecurityApprovalRow
} from './security-approval-verification'
import {
  buildMigratedCapabilityBundle,
  exportReadOnlyBundleMirror,
  parseBundleDbRow,
  parseBundleJson,
  toBundleRecord
} from './bot-capability-bundle-registry'

export {
  controlPlaneBundleMirrorPath,
  getRuntimeActiveCapabilityBundle,
  getRuntimeCapabilityBundleRecord,
  registerRuntimeCapabilityBundleStore,
  setRuntimeActiveCapabilityBundleReader,
  setRuntimeCapabilityBundleRecordReader,
  verifySoulBaselineIntegrity,
  type ActiveCapabilityBundleReader,
  type CapabilityBundleRecordReader
} from './bot-capability-bundle-registry'

const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000
const BUNDLE_SELECT_COLUMNS =
  'bot_id, bundle_json, draft_bundle_json, approval_status, approved_by_principal, approved_at, enabled, updated_at'

export type BotCapabilityBundleStoreOptions = {
  userDataPath?: string
  homeDir?: string
  platform?: NodeJS.Platform
  now?: () => number
}

export class BotCapabilityBundleStore {
  private readonly userDataPath: string
  private readonly homeDir: string
  private readonly platform: NodeJS.Platform
  private readonly now: () => number

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    options: BotCapabilityBundleStoreOptions = {}
  ) {
    this.userDataPath = options.userDataPath ?? getProfileUserDataPath()
    this.homeDir = options.homeDir ?? homedir()
    this.platform = options.platform ?? process.platform
    this.now = options.now ?? Date.now
  }

  getBundleRecord(botId: string): BotCapabilityBundleRecord | null {
    const raw = this.orchestrationDb.db
      .prepare(`SELECT ${BUNDLE_SELECT_COLUMNS} FROM bot_capability_bundles WHERE bot_id = ?`)
      .get(botId)
    const row = parseBundleDbRow(raw)
    return row ? toBundleRecord(row) : null
  }

  getActiveBundle(botId: string): BotCapabilityBundle | null {
    const record = this.getBundleRecord(botId)
    return record?.enabled ? record.activeBundle : null
  }

  listActiveBundles(): BotCapabilityBundle[] {
    const rawRows = this.orchestrationDb.db
      .prepare(
        `SELECT ${BUNDLE_SELECT_COLUMNS} FROM bot_capability_bundles
         WHERE enabled = 1 AND (approval_status = 'active' OR approved_at IS NOT NULL)
         ORDER BY bot_id ASC`
      )
      .all()
    return rawRows.flatMap((raw) => {
      const row = parseBundleDbRow(raw)
      const parsed = row ? parseBundleJson(row.bundle_json) : null
      return parsed ? [parsed] : []
    })
  }

  /** One-time idempotent migration from legacy <botHome>/.orca JSON files into SQLite authority. */
  async migrateBotHomeCapabilitiesToSql(input: {
    botId: string
    botHome: string
    defaultSlaTier?: BotCapabilitySlaTier
  }): Promise<{ migrated: boolean; bundle: BotCapabilityBundle }> {
    const existing = this.getActiveBundle(input.botId)
    if (existing) {
      return { migrated: false, bundle: existing }
    }
    const [cliAllowlist, skillMounts] = await Promise.all([
      readBotCliAllowlist(input.botHome),
      readBotSkillMounts(input.botHome)
    ])
    const bundle = buildMigratedCapabilityBundle({
      botId: input.botId,
      authorizedCliCommands: cliAllowlist.commands,
      vaultSkillIds: Object.values(skillMounts.mounts)
        .map((entry) => entry.vaultId)
        .sort((a, b) => a.localeCompare(b)),
      defaultSlaTier: input.defaultSlaTier
    })
    const isoNow = new Date(this.now()).toISOString()
    const db = this.orchestrationDb.db
    const inserted = runLifecycleWriteTransaction(db, 'migrate_bot_capabilities_to_sql', () => {
      if (db.prepare('SELECT 1 FROM bot_capability_bundles WHERE bot_id = ?').get(input.botId)) {
        return false
      }
      db.prepare(
        `INSERT INTO bot_capability_bundles (
           bot_id, cli_mode, max_mandate_tier, has_exclusive_resource, sla_tier,
           bundle_json, draft_bundle_json, approval_status, approved_by_principal,
           approved_at, enabled, updated_at
         ) VALUES (?, ?, ?, 0, ?, ?, NULL, 'active', 'orca:owner:migration', ?, 1, ?)`
      ).run(
        input.botId,
        bundle.toolkit.cliMode,
        bundle.policyAndProbes.maxMandateTier,
        bundle.routingCard.slaTier,
        JSON.stringify(bundle),
        isoNow,
        isoNow
      )
      return true
    })
    if (inserted) {
      await exportReadOnlyBundleMirror(input.botId, bundle, this.userDataPath)
      return { migrated: true, bundle }
    }
    return { migrated: false, bundle: this.getActiveBundle(input.botId) ?? bundle }
  }

  async proposeCapabilityBundle(input: {
    bundle: BotCapabilityBundle
    originSessionId?: string | null
    originMessageId?: string | null
    ttlMs?: number
  }): Promise<BotCapabilitiesBundleProposeResult> {
    const parsed = BotCapabilityBundleSchema.safeParse(input.bundle)
    if (!parsed.success) {
      throw new OrchestrationError(
        'invalid_capability_bundle',
        parsed.error.issues[0]?.message ?? 'Invalid BotCapabilityBundle payload.'
      )
    }
    const bundle = parsed.data
    await assertAllowedMountPaths(bundle.mountsAndLocks, {
      homeDir: this.homeDir,
      userDataPath: this.userDataPath,
      platform: this.platform
    })
    const payloadDigest = computeCanonicalPayloadDigest(bundle)
    const nowMs = this.now()
    const isoNow = new Date(nowMs).toISOString()
    const expiresAt = nowMs + (input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS)
    const approvalId = `apr_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const decisionCardJson = JSON.stringify({
      kind: 'capability_bundle_apply',
      botId: bundle.botId,
      payloadDigest,
      summary: bundle.routingCard.summary,
      cliMode: bundle.toolkit.cliMode,
      maxMandateTier: bundle.policyAndProbes.maxMandateTier,
      exclusiveResources: bundle.mountsAndLocks.exclusiveResources,
      writablePaths: bundle.mountsAndLocks.writablePaths
    })

    const db = this.orchestrationDb.db
    runLifecycleWriteTransaction(db, 'propose_capability_bundle', () => {
      if (db.prepare('SELECT 1 FROM bot_capability_bundles WHERE bot_id = ?').get(bundle.botId)) {
        db.prepare(
          `UPDATE bot_capability_bundles
           SET draft_bundle_json = ?, approval_status = 'pending_owner_approval', updated_at = ?
           WHERE bot_id = ?`
        ).run(JSON.stringify(bundle), isoNow, bundle.botId)
      } else {
        db.prepare(
          `INSERT INTO bot_capability_bundles (
             bot_id, cli_mode, max_mandate_tier, has_exclusive_resource, sla_tier,
             bundle_json, draft_bundle_json, approval_status, approved_by_principal,
             approved_at, enabled, updated_at
           ) VALUES (?, ?, ?, ?, ?, '{}', ?, 'pending_owner_approval', NULL, NULL, 1, ?)`
        ).run(
          bundle.botId,
          bundle.toolkit.cliMode,
          bundle.policyAndProbes.maxMandateTier,
          bundle.mountsAndLocks.exclusiveResources.length > 0 ? 1 : 0,
          bundle.routingCard.slaTier,
          JSON.stringify(bundle),
          isoNow
        )
      }
      insertPendingSecurityApproval(this.orchestrationDb, {
        approvalId,
        approvalKind: 'capability_bundle_apply',
        targetRefId: bundle.botId,
        payloadDigest,
        decisionCardJson,
        originSessionId: input.originSessionId,
        originMessageId: input.originMessageId,
        expiresAt,
        createdAt: nowMs
      })
    })
    return {
      botId: bundle.botId,
      approvalId,
      payloadDigest,
      approvalStatus: 'pending_owner_approval',
      expiresAt
    }
  }

  async activateApprovedBundle(input: {
    approvalId: string
    approvedByPrincipal: string
  }): Promise<BotCapabilityBundleRecord> {
    const db = this.orchestrationDb.db
    const preApproval = readSecurityApprovalRow(
      this.orchestrationDb,
      input.approvalId,
      'capability_bundle_apply'
    )
    const preDraft = this.getBundleRecord(preApproval.target_ref_id)?.draftBundle
    if (!preDraft) {
      throw new OrchestrationError(
        'draft_bundle_missing',
        `No pending capability bundle draft exists for bot ${preApproval.target_ref_id}.`
      )
    }
    await assertAllowedMountPaths(preDraft.mountsAndLocks, {
      homeDir: this.homeDir,
      userDataPath: this.userDataPath,
      platform: this.platform
    })

    const nowMs = this.now()
    const isoNow = new Date(nowMs).toISOString()
    const { activatedBundle, activatedRecord } = runLifecycleWriteTransaction(
      db,
      'activate_approved_capability_bundle',
      () => {
        const approval = readSecurityApprovalRow(
          this.orchestrationDb,
          input.approvalId,
          'capability_bundle_apply'
        )
        const draftBundle = this.getBundleRecord(approval.target_ref_id)?.draftBundle
        if (!draftBundle) {
          throw new OrchestrationError(
            'draft_bundle_missing',
            `No pending capability bundle draft exists for bot ${approval.target_ref_id}.`
          )
        }
        assertSecurityApprovalApproved(approval, nowMs, computeCanonicalPayloadDigest(draftBundle))
        db.prepare(
          `UPDATE bot_capability_bundles
           SET cli_mode = ?, max_mandate_tier = ?, has_exclusive_resource = ?, sla_tier = ?,
               bundle_json = ?, draft_bundle_json = NULL, approval_status = 'active',
               approved_by_principal = ?, approved_at = ?, updated_at = ?
           WHERE bot_id = ?`
        ).run(
          draftBundle.toolkit.cliMode,
          draftBundle.policyAndProbes.maxMandateTier,
          draftBundle.mountsAndLocks.exclusiveResources.length > 0 ? 1 : 0,
          draftBundle.routingCard.slaTier,
          JSON.stringify(draftBundle),
          input.approvedByPrincipal,
          isoNow,
          isoNow,
          draftBundle.botId
        )
        return {
          activatedBundle: draftBundle,
          activatedRecord: this.getBundleRecord(draftBundle.botId)!
        }
      }
    )
    await exportReadOnlyBundleMirror(activatedBundle.botId, activatedBundle, this.userDataPath)
    return activatedRecord
  }
}
