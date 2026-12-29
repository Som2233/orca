import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleStore } from '../../../../../bot-capabilities/bot-capability-bundle-store'
import { StandingProgramStore } from '../../../../../bots/standing-program-store'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'

export async function seedWorkerBundle(
  db: OrchestrationDb,
  input: {
    botId: string
    userDataPath: string
    homeDir: string
    writablePaths?: string[]
    exclusiveResources?: string[]
    maxMandateTier?: BotCapabilityBundle['policyAndProbes']['maxMandateTier']
    slaTier?: BotCapabilityBundle['routingCard']['slaTier']
    slaOverrideMs?: number
  }
): Promise<void> {
  const store = new BotCapabilityBundleStore(db, {
    userDataPath: input.userDataPath,
    homeDir: input.homeDir
  })
  const bundle: BotCapabilityBundle = {
    schemaVersion: 3,
    botId: input.botId,
    routingCard: {
      summary: `${input.botId} worker`,
      accepts: ['ops'],
      excludes: [],
      slaTier: input.slaTier ?? 'routine_ops',
      ...(input.slaOverrideMs !== undefined ? { slaOverrideMs: input.slaOverrideMs } : {})
    },
    toolkit: {
      cliMode: 'allowlist_hooked',
      authorizedCliCommands: [],
      relayMcpServers: [],
      vaultSkillIds: []
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: input.writablePaths ?? [],
      worktreeRepos: [],
      exclusiveResources: input.exclusiveResources ?? [],
      secretGrants: [],
      orcaBrowserProfiles: []
    },
    policyAndProbes: {
      maxMandateTier: input.maxMandateTier ?? 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: []
    }
  }
  const proposed = await store.proposeCapabilityBundle({ bundle })
  db.db
    .prepare(
      `UPDATE security_approval_requests
       SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = 1000
       WHERE approval_id = ?`
    )
    .run(proposed.approvalId)
  await store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
}

export async function seedObserveProgram(
  db: OrchestrationDb,
  input: { programId: string; scopeKey: string; targetChatId: string; userDataPath: string }
): Promise<void> {
  const progStore = new StandingProgramStore(db, { userDataPath: input.userDataPath })
  const proposed = await progStore.proposeStandingProgram({
    allowOwnerDirect: true,
    manifest: {
      schemaVersion: 1,
      programId: input.programId,
      title: `Observe Program ${input.programId}`,
      scopeTag: 'ops',
      scopeKey: input.scopeKey,
      mountsRef: {
        readOnlyPaths: [],
        writablePaths: [],
        worktreeRepos: [],
        exclusiveResources: []
      },
      parentItemNumber: 1,
      phase: 'observe',
      defaultMandateTier: 'M2_REVERSIBLE_ROUTINE',
      observeMinDays: 7,
      ownerPrincipal: 'orca:owner',
      allowedPrincipals: ['orca:owner']
    }
  })
  db.db
    .prepare(
      `UPDATE security_approval_requests
       SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = 1000
       WHERE approval_id = ?`
    )
    .run(proposed.approvalId)
  await progStore.activateApprovedProgram({ approvalId: proposed.approvalId })
  db.db
    .prepare(
      `INSERT INTO scope_anchor_bindings
       (anchor_type, anchor_key, program_id, scope_key, owner_principal, allowed_principals_json,
        bound_mandate_tier, target_bot, target_chat_id, status, updated_at)
       VALUES ('bot_item', ?, ?, ?, 'orca:owner', '["orca:owner"]',
               'M2_REVERSIBLE_ROUTINE', 'worker-m2', ?, 'active', '2026-12-29T00:00:00Z')`
    )
    .run(`anchor-${input.programId}`, input.programId, input.scopeKey, input.targetChatId)
}

export function seedTaskWithMandate(
  db: OrchestrationDb,
  input: {
    runId: string
    spec: string
    mandateTier: BotCapabilityBundle['policyAndProbes']['maxMandateTier']
  }
) {
  const task = db.createTask({ runId: input.runId, spec: input.spec })
  db.db.prepare('UPDATE tasks SET mandate_tier = ? WHERE id = ?').run(input.mandateTier, task.id)
  return task
}

export async function createAdversarialTempEnv(tempDirs: string[], prefix: string) {
  const root = await fsp.mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(root)
  const homeDir = join(root, 'home')
  const userDataPath = join(root, 'userData')
  const writableRoot = join(root, 'writable')
  await Promise.all([
    fsp.mkdir(homeDir, { recursive: true }),
    fsp.mkdir(userDataPath, { recursive: true }),
    fsp.mkdir(writableRoot, { recursive: true })
  ])
  return { root, homeDir, userDataPath, writableRoot }
}
