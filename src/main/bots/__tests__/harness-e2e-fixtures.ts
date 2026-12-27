// Shared real-SQLite v59 + temp filesystem fixture builder for E2E-01..E2E-12 (SSOT Ch. 5).
import { randomUUID } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { createOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { clearSessionCallerTokenRegistry } from '../../runtime/rpc/dispatch/caller-session-token-registry'
import { resetGlobalComposingState } from '../../notifications/global-composing-focus-state'
import { DESKTOP_RPC_CALLER } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { SecurityApprovalCallerContext } from '../../runtime/rpc/methods/harness/security-approval-caller-guard'

export type HarnessE2eEnv = {
  rootDir: string
  userDataPath: string
  homeDir: string
  memoryRoot: string
  workspaceDir: string
  db: OrchestrationDb
  cleanup: () => Promise<void>
}

export const DESKTOP_CALLER_CONTEXT: SecurityApprovalCallerContext = {
  caller: DESKTOP_RPC_CALLER
}

export const LOCAL_CLI_CALLER_CONTEXT: SecurityApprovalCallerContext = {
  caller: { kind: 'local-cli' }
}

export async function createHarnessE2eEnv(prefix = 'orca-e2e-'): Promise<HarnessE2eEnv> {
  const rootDir = await fsp.mkdtemp(join(tmpdir(), prefix))
  const userDataPath = join(rootDir, 'userData')
  const homeDir = join(rootDir, 'home')
  const memoryRoot = join(homeDir, '.orca', 'memory')
  const workspaceDir = join(rootDir, 'workspace')
  await Promise.all([
    fsp.mkdir(userDataPath, { recursive: true }),
    fsp.mkdir(memoryRoot, { recursive: true }),
    fsp.mkdir(workspaceDir, { recursive: true })
  ])
  const db = new OrchestrationDb(join(userDataPath, 'orchestration.sqlite'))
  clearSessionCallerTokenRegistry()
  resetGlobalComposingState()

  return {
    rootDir,
    userDataPath,
    homeDir,
    memoryRoot,
    workspaceDir,
    db,
    cleanup: async () => {
      clearSessionCallerTokenRegistry()
      resetGlobalComposingState()
      db.close()
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export function makeCompositeBundle(
  botId: string,
  overrides: {
    summary?: string
    accepts?: string[]
    excludes?: string[]
    slaTier?: BotCapabilityBundle['routingCard']['slaTier']
    cliMode?: BotCapabilityBundle['toolkit']['cliMode']
    authorizedCliCommands?: string[]
    relayMcpServers?: string[]
    vaultSkillIds?: string[]
    readOnlyPaths?: string[]
    writablePaths?: string[]
    worktreeRepos?: string[]
    exclusiveResources?: string[]
    maxMandateTier?: BotCapabilityBundle['policyAndProbes']['maxMandateTier']
    verificationProbes?: BotCapabilityBundle['policyAndProbes']['verificationProbes']
  } = {}
): BotCapabilityBundle {
  return {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: overrides.summary ?? `Composite worker ${botId}`,
      accepts: overrides.accepts ?? ['account_audit', 'backend_fix'],
      excludes: overrides.excludes ?? ['unscoped_billing'],
      slaTier: overrides.slaTier ?? 'routine_ops'
    },
    toolkit: {
      cliMode: overrides.cliMode ?? 'allowlist_hooked',
      authorizedCliCommands: overrides.authorizedCliCommands ?? ['ext-browser-cli', 'node'],
      relayMcpServers: overrides.relayMcpServers ?? ['orca-harness-mcp'],
      vaultSkillIds: overrides.vaultSkillIds ?? []
    },
    mountsAndLocks: {
      readOnlyPaths: overrides.readOnlyPaths ?? [],
      writablePaths: overrides.writablePaths ?? [],
      worktreeRepos: overrides.worktreeRepos ?? [],
      exclusiveResources: overrides.exclusiveResources ?? [],
      secretGrants: []
    },
    policyAndProbes: {
      maxMandateTier: overrides.maxMandateTier ?? 'M3_HIGH_IMPACT_GATED',
      m1AllowedRpcMethods: ['memory.show', 'memory.search'],
      m2AllowedRpcMethods: ['files.write', 'git.commit'],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: overrides.verificationProbes ?? ['no_secret_leak']
    }
  }
}

export function createSeedRunAndTask(
  db: OrchestrationDb,
  input: {
    runId?: string
    taskId: string
    title?: string
    mandateTier?: 'M1_READ_AND_REPORT' | 'M2_REVERSIBLE_ROUTINE' | 'M3_HIGH_IMPACT_GATED'
    primarySurfaceKind?: 'chat_only' | 'multi_mount_fs' | 'exclusive_resource' | 'git_worktree'
    dependsOn?: string[]
    isIntegrationNode?: boolean
  }
): { runId: string; taskId: string } {
  let runId = input.runId
  if (!runId || !db.getRun(runId)) {
    const created = db.createRun({
      objective: `E2E run for ${input.taskId}`,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: createOrcaSessionId(randomUUID)
    })
    runId = created.id
  }
  const task = db.createTask({
    id: input.taskId,
    runId,
    spec: `Spec for ${input.taskId}`,
    taskTitle: input.title ?? input.taskId,
    deps: input.dependsOn ?? []
  })
  db.db
    .prepare(
      `UPDATE tasks
       SET mandate_tier = ?, primary_surface_kind = ?, is_integration_node = ?
       WHERE id = ?`
    )
    .run(
      input.mandateTier ?? 'M1_READ_AND_REPORT',
      input.primarySurfaceKind ?? 'chat_only',
      input.isIntegrationNode ? 1 : 0,
      task.id
    )
  return { runId, taskId: task.id }
}
