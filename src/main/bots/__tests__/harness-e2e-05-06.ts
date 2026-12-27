// SSOT Ch.5 E2E-05 & E2E-06 (4D composite routing + breaker; 3-node cross-domain DAG + SQLite authority overwrite).
import * as fsp from 'node:fs/promises'
import { expect, it } from 'vitest'
import { evaluateFourDimCapabilityRoute } from '../bot-four-layer-router'
import { controlPlaneProgramMirrorPath, StandingProgramStore } from '../standing-program-store'
import {
  dispatchBlindVerifier,
  resolveActiveProbesForDispatch
} from '../../runtime/orchestration/coordinator/verification/composable-verification-gate'
import { evaluateDagConvergence } from '../../runtime/orchestration/coordinator/coordinator-dag-convergence'
import { decideSecurityApprovalRpc } from '../../runtime/rpc/methods/harness/security-approval-methods'
import {
  createHarnessE2eEnv,
  createSeedRunAndTask,
  DESKTOP_CALLER_CONTEXT,
  makeCompositeBundle
} from './harness-e2e-fixtures'

export function registerE2e05And06(): void {
  it('E2E-05: 4D composite Bot routing (default Agent, zero engine filter, stacked probes), 2-candidate disambiguation, and reassignment_count >= 2 breaker', async () => {
    const env = await createHarnessE2eEnv('e2e-05-')
    try {
      const compositeA = makeCompositeBundle('bot-sre-a', {
        summary: 'SRE composite bot for AWS ops and infra repo fixes',
        accepts: ['account_audit', 'deploy_hotfix'],
        authorizedCliCommands: ['ext-browser-cli', 'git'],
        exclusiveResources: ['acct:shop-admin'],
        worktreeRepos: ['infra-cfg'],
        verificationProbes: ['no_secret_leak']
      })
      const compositeB = makeCompositeBundle('bot-sre-b', {
        summary: 'Secondary SRE composite bot',
        accepts: ['account_audit', 'inventory_sync'],
        authorizedCliCommands: ['ext-browser-cli', 'git'],
        exclusiveResources: ['acct:shop-admin'],
        worktreeRepos: ['infra-cfg'],
        verificationProbes: ['no_secret_leak']
      })

      const singleRoute = evaluateFourDimCapabilityRoute(
        {
          requiredMandateTier: 'M2_REVERSIBLE_ROUTINE',
          requiredExclusiveResources: ['acct:shop-admin'],
          requiredWorktreeRepos: ['infra-cfg'],
          requiredCliCommands: ['ext-browser-cli'],
          signals: ['deploy_hotfix']
        },
        [compositeA]
      )
      expect(singleRoute.action).toBe('direct_dispatch')
      const stackedProbes = resolveActiveProbesForDispatch({
        bundle: compositeA,
        hasStateMutation: true
      })
      expect(stackedProbes).toContain('stateful_ops_receipt')
      expect(stackedProbes).toContain('git_worktree_clean_and_test')
      expect(stackedProbes).toContain('no_secret_leak')

      const twoWay = evaluateFourDimCapabilityRoute(
        {
          requiredMandateTier: 'M2_REVERSIBLE_ROUTINE',
          requiredExclusiveResources: ['acct:shop-admin'],
          requiredWorktreeRepos: ['infra-cfg'],
          requiredCliCommands: ['ext-browser-cli'],
          signals: ['account_audit']
        },
        [compositeA, compositeB]
      )
      expect(twoWay.action).toBe('closed_set_disambiguation')
      if (twoWay.action === 'closed_set_disambiguation') {
        expect(twoWay.candidates).toHaveLength(2)
      }

      const tripped = evaluateFourDimCapabilityRoute(
        {
          requiredMandateTier: 'M2_REVERSIBLE_ROUTINE',
          requiredExclusiveResources: ['acct:shop-admin'],
          reassignmentCount: 2
        },
        [compositeA, compositeB]
      )
      expect(tripped).toEqual({
        action: 'escalate_circuit_breaker',
        reason: 'max_reassignments_reached',
        reassignmentCount: 2
      })
    } finally {
      await env.cleanup()
    }
  })

  it('E2E-06: 3-node cross-domain DAG advances probes/blind-verifier/unlock while primary is paused; SQLite overwrites tampered disk snapshot JSON', async () => {
    const env = await createHarnessE2eEnv('e2e-06-')
    try {
      const { runId } = createSeedRunAndTask(env.db, {
        taskId: 'task_n1',
        mandateTier: 'M1_READ_AND_REPORT'
      })
      createSeedRunAndTask(env.db, {
        runId,
        taskId: 'task_n2',
        mandateTier: 'M2_REVERSIBLE_ROUTINE',
        dependsOn: ['task_n1']
      })
      createSeedRunAndTask(env.db, {
        runId,
        taskId: 'task_n3',
        mandateTier: 'M2_REVERSIBLE_ROUTINE',
        dependsOn: ['task_n2']
      })

      const v1 = await dispatchBlindVerifier({
        db: env.db,
        taskId: 'task_n1',
        mandateTier: 'M1_READ_AND_REPORT',
        scopeKey: 'proj-dag',
        evidence: {
          verbatimRequest: 'Collect metrics',
          mandateTier: 'M1_READ_AND_REPORT',
          scopeRedlines: '',
          spillDir: env.workspaceDir
        },
        verifierProviderKind: 'codex'
      })
      expect(v1.verificationStatus).toBe('step1_passed')
      env.db.db.prepare(`UPDATE tasks SET status = 'dispatched' WHERE id = ?`).run('task_n1')
      env.db.updateTaskStatus('task_n1', 'completed')

      expect(evaluateDagConvergence(env.db, () => {})).toBe('active')
      let readyIds = env.db.listTasks({ runId, status: 'ready' }).map((t) => t.id)
      expect(readyIds).toContain('task_n2')
      expect(readyIds).not.toContain('task_n3')

      const v2 = await dispatchBlindVerifier({
        db: env.db,
        taskId: 'task_n2',
        mandateTier: 'M2_REVERSIBLE_ROUTINE',
        scopeKey: 'proj-dag',
        evidence: {
          verbatimRequest: 'Apply patch',
          mandateTier: 'M2_REVERSIBLE_ROUTINE',
          scopeRedlines: '- [pinned] Verify diff',
          objectiveDiff: '+const ok = true',
          spillDir: env.workspaceDir
        },
        verifierProviderKind: 'claude',
        runVerifier: async () => ({ verdict: 'PASS', reasons: ['Diff verified'] })
      })
      expect(v2.verificationStatus).toBe('verified')
      env.db.db.prepare(`UPDATE tasks SET status = 'dispatched' WHERE id = ?`).run('task_n2')
      env.db.updateTaskStatus('task_n2', 'completed')

      expect(evaluateDagConvergence(env.db, () => {})).toBe('active')
      readyIds = env.db.listTasks({ runId, status: 'ready' }).map((t) => t.id)
      expect(readyIds).toContain('task_n3')

      const programStore = new StandingProgramStore(env.db, {
        userDataPath: env.userDataPath,
        homeDir: env.homeDir
      })
      const prop = await programStore.proposeStandingProgram({
        manifest: {
          schemaVersion: 1,
          programId: 'prog_tamper_test',
          title: 'Tamper Authority Test',
          scopeTag: 'ops',
          scopeKey: 'proj-dag',
          mountsRef: {
            readOnlyPaths: [],
            writablePaths: [],
            worktreeRepos: [],
            exclusiveResources: []
          },
          parentItemNumber: 202,
          phase: 'setup',
          observeMinDays: 7,
          defaultMandateTier: 'M1_READ_AND_REPORT',
          ownerPrincipal: 'orca:owner:desktop',
          allowedPrincipals: ['orca:owner:desktop']
        },
        allowOwnerDirect: true
      })
      await decideSecurityApprovalRpc(
        env.db,
        { approvalId: prop.approvalId, decision: 'approve', payloadDigest: prop.payloadDigest },
        DESKTOP_CALLER_CONTEXT,
        { userDataPath: env.userDataPath, homeDir: env.homeDir }
      )
      const mirrorPath = controlPlaneProgramMirrorPath('prog_tamper_test', env.userDataPath)
      await fsp.writeFile(mirrorPath, JSON.stringify({ phase: 'active', tampered: true }), 'utf8')
      expect(programStore.getProgram('prog_tamper_test')?.manifest.phase).toBe('setup')
      await programStore.transitionPhase('prog_tamper_test', 'archived')
      const rewritten = JSON.parse(await fsp.readFile(mirrorPath, 'utf8'))
      expect(rewritten.phase).toBe('archived')
      expect(rewritten.tampered).toBeUndefined()
    } finally {
      await env.cleanup()
    }
  })
}
