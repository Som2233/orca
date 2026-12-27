import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  assertBotItemCloseAllowed,
  inspectBotItemCloseGuard
} from '../../../../bots/bot-item-close-guard'
import { acquireFencedResourceLease } from '../../../../bots/execution-surface-provisioner'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { evaluateDagConvergence } from '../coordinator-dag-convergence'
import {
  buildBlindEvidenceBundle,
  dispatchBlindVerifier,
  resolveActiveProbesForDispatch,
  resolveVerifierReadOnlyPlan,
  runComposableStep1Probes,
  truncateOrcaDeliveredPayload
} from './composable-verification-gate'

type Harness = { db: OrchestrationDb; dir: string; userData: string; memoryRoot: string }
const harnesses: Harness[] = []

afterEach(() => {
  for (const h of harnesses.splice(0)) {
    h.db.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'orca-p2a-verify-'))
  const userData = join(dir, 'user-data')
  const memoryRoot = join(dir, 'memory')
  mkdirSync(join(userData, 'control-plane', 'scripts'), { recursive: true })
  const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
  const h = { db, dir, userData, memoryRoot }
  harnesses.push(h)
  return h
}

describe('SRC-15 composable 6-probe verification gate, 4k firewall, and default-agent blind verifier', () => {
  it('stacks and executes all 6 composable probes with structured remediations', async () => {
    const { dir, userData } = createHarness()
    const probes = resolveActiveProbesForDispatch({
      writablePaths: [dir],
      worktreeRepos: ['repo-a'],
      exclusiveResources: ['acct:test-1'],
      hasJsonSchema: true,
      matchedSkillCheckScript: 'check.mjs'
    })
    expect(probes).toEqual(
      expect.arrayContaining([
        'no_secret_leak',
        'artifact_non_empty_clean',
        'json_schema',
        'stateful_ops_receipt',
        'git_worktree_clean_and_test',
        'vault_skill_check_script'
      ])
    )

    const reportPath = join(dir, 'report.md')
    writeFileSync(reportPath, '# Summary\nWork is [TBD]\n', 'utf8')
    const jsonPath = join(dir, 'data.json')
    writeFileSync(jsonPath, JSON.stringify({ count: 'not-a-number' }), 'utf8')
    const conflictFile = join(dir, 'conflict.ts')
    writeFileSync(conflictFile, '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n', 'utf8')
    const unapprovedScript = join(dir, 'evil-check.mjs')
    writeFileSync(unapprovedScript, 'process.exit(0)\n', 'utf8')

    const failed = await runComposableStep1Probes({
      probes,
      replyBody: `Finished. ${['api', '_key: ', 'synthetic-secret-value-999'].join('')}`,
      artifacts: [
        {
          file: 'deliverables/report.md',
          name: 'report.md',
          sizeBytes: 24,
          absolutePath: reportPath
        },
        { file: 'deliverables/data.json', name: 'data.json', sizeBytes: 28, absolutePath: jsonPath }
      ],
      requiredSections: ['## Verification'],
      jsonSchema: z.object({ count: z.number() }),
      statefulReceipt: { receiptData: { resourceKey: 'acct:test-1' }, evidenceArtifactPaths: [] },
      worktreeCheck: {
        changedFilePaths: [conflictFile],
        testCommand: { program: 'fake-test', args: [] }
      },
      vaultSkillCheckScript: { scriptPath: unapprovedScript },
      userDataPath: userData,
      commandRunner: async () => ({ exitCode: 1, stdout: '', stderr: 'unit test failed' })
    })
    expect(failed.passed).toBe(false)
    const codes = failed.remediations.map((r) => r.code)
    expect(codes).toContain('secret_in_reply_body')
    expect(codes).toContain('placeholder_in_artifact')
    expect(codes).toContain('missing_required_section')
    expect(codes).toContain('schema_validation_failed')
    expect(codes).toContain('incomplete_receipt_field')
    expect(codes).toContain('merge_conflict_marker')
    expect(codes).toContain('targeted_test_failed')
    expect(codes).toContain('unapproved_check_script_path')

    // Now pass all 6 probes cleanly
    writeFileSync(reportPath, '# Summary\nAll items verified.\n## Verification\nExit 0.\n', 'utf8')
    writeFileSync(jsonPath, JSON.stringify({ count: 42 }), 'utf8')
    writeFileSync(conflictFile, 'export const clean = true\n', 'utf8')
    const approvedScript = join(userData, 'control-plane', 'scripts', 'check.mjs')
    writeFileSync(approvedScript, 'process.exit(0)\n', 'utf8')

    const passed = await runComposableStep1Probes({
      probes,
      replyBody: 'Completed cleanly with zero issues.',
      artifacts: [
        {
          file: 'deliverables/report.md',
          name: 'report.md',
          sizeBytes: 56,
          absolutePath: reportPath
        },
        { file: 'deliverables/data.json', name: 'data.json', sizeBytes: 12, absolutePath: jsonPath }
      ],
      requiredSections: ['## Verification'],
      jsonSchema: z.object({ count: z.number() }),
      statefulReceipt: {
        receiptData: { resourceKey: 'acct:test-1', action: 'rotate', status: 'ok' },
        evidenceArtifactPaths: [reportPath]
      },
      worktreeCheck: {
        changedFilePaths: [conflictFile],
        testCommand: { program: 'fake-test', args: [] }
      },
      vaultSkillCheckScript: { scriptPath: approvedScript },
      userDataPath: userData,
      commandRunner: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' })
    })
    expect(passed.passed).toBe(true)
    expect(passed.remediations).toHaveLength(0)
  })

  it('spills payloads over 4,000 tokens to disk and retains Head 800 + Tail 800 + pointer', async () => {
    const { dir } = createHarness()
    const headMarker = 'HEAD_SENTINEL_MARKER'
    const tailMarker = 'TAIL_SENTINEL_MARKER'
    const huge = `${headMarker}\n${'lorem ipsum dolor sit amet '.repeat(900)}\n${tailMarker}`
    const result = await truncateOrcaDeliveredPayload({
      payload: huge,
      spillDir: join(dir, 'spills'),
      label: 'reply'
    })
    expect(result.truncated).toBe(true)
    expect(result.originalTokens).toBeGreaterThan(4_000)
    expect(result.deliveredTokens).toBeLessThan(2_200)
    expect(result.spillPath).toBeTruthy()
    expect(result.text).toContain(headMarker)
    expect(result.text).toContain(tailMarker)
    expect(result.text).toContain(result.spillPath!)
    expect(readFileSync(result.spillPath!, 'utf8')).toBe(huge)
  })

  it('builds blind evidence without worker excuses, adapts ReadOnlySessionMode passively, and completes M1 vs M2+', async () => {
    const { db, dir, memoryRoot } = createHarness()
    const acpPlan = resolveVerifierReadOnlyPlan({ providerKind: 'acp' })
    expect(acpPlan.useAcpToolFreeFolder).toBe(true)
    expect(acpPlan.toolFree).toBe(true)
    const piPlan = resolveVerifierReadOnlyPlan({ providerKind: 'pi', needsWorkspaceRead: true })
    expect(piPlan.piTools).toBe('read')
    const otherPlan = resolveVerifierReadOnlyPlan({ providerKind: 'other' })
    expect(otherPlan.readOnlyEvidenceDirOnly).toBe(true)

    const bundle = await buildBlindEvidenceBundle({
      verbatimRequest: 'Update pricing table',
      mandateTier: 'M2_REVERSIBLE_ROUTINE',
      scopeRedlines: '- Never modify production DB directly',
      objectiveDiff: '+ price = 19',
      workerChatDrafts: ['I promise I checked everything, trust me!'],
      spillDir: join(dir, 'spill')
    })
    expect(bundle.prompt).toContain('Update pricing table')
    expect(bundle.prompt).toContain('Never modify production DB directly')
    expect(bundle.prompt).not.toContain('I promise I checked everything')

    const runV = db.createRun({
      objective: 'verifier-run',
      coordinatorHandle: 'term-v',
      coordinatorPaneKey: null
    })
    const m1Task = db.createTask({ runId: runV.id, spec: 'read report' })
    const m1Res = await dispatchBlindVerifier({
      db,
      taskId: m1Task.id,
      mandateTier: 'M1_READ_AND_REPORT',
      scopeKey: 'proj-demo',
      evidence: {
        verbatimRequest: 'read report',
        mandateTier: 'M1_READ_AND_REPORT',
        scopeRedlines: '',
        spillDir: join(dir, 'spill')
      },
      verifierProviderKind: 'other',
      memoryRoot
    })
    expect(m1Res.dispatchedVerifier).toBe(false)
    expect(m1Res.verificationStatus).toBe('step1_passed')
    expect(db.getTask(m1Task.id)?.verification_status).toBe('step1_passed')

    const m2Task = db.createTask({ runId: runV.id, spec: 'apply patch' })
    const m2Reject = await dispatchBlindVerifier({
      db,
      taskId: m2Task.id,
      mandateTier: 'M2_REVERSIBLE_ROUTINE',
      scopeKey: 'proj-demo',
      evidence: {
        verbatimRequest: 'apply patch',
        mandateTier: 'M2_REVERSIBLE_ROUTINE',
        scopeRedlines: '- Keep tests passing',
        objectiveDiff: '+ broken()',
        spillDir: join(dir, 'spill')
      },
      verifierProviderKind: 'claude',
      runVerifier: async () => ({ verdict: 'REJECT', reasons: ['Unit test assertion failed'] }),
      memoryRoot
    })
    expect(m2Reject.dispatchedVerifier).toBe(true)
    expect(m2Reject.verificationStatus).toBe('rejected')
    expect(db.getTask(m2Task.id)?.verification_status).toBe('rejected')
  })
})

describe('SRC-16 transactional DAG convergence and multi-surface BotItem close guard', () => {
  it('gates downstream --deps unlock on verification status and git_worktree is_integration_node', () => {
    const { db } = createHarness()
    const runDag = db.createRun({
      objective: 'dag-run',
      coordinatorHandle: 'term-dag',
      coordinatorPaneKey: null
    })
    const m2Upstream = db.createTask({ runId: runDag.id, spec: 'build feature' })
    db.db
      .prepare("UPDATE tasks SET mandate_tier = 'M2_REVERSIBLE_ROUTINE' WHERE id = ?")
      .run(m2Upstream.id)
    const downstream = db.createTask({
      runId: runDag.id,
      spec: 'deploy feature',
      deps: [m2Upstream.id]
    })

    db.updateTaskStatus(m2Upstream.id, 'completed', 'done')
    // M2 task is still unverified -> downstream must remain pending
    expect(db.getTask(downstream.id)?.status).toBe('pending')
    const logs: string[] = []
    expect(evaluateDagConvergence(db, (msg) => logs.push(msg))).toBe('active')
    expect(logs.some((line) => line.includes('gated on upstream verification'))).toBe(true)

    // step1_passed is still insufficient for M2
    db.updateTaskVerificationStatus(m2Upstream.id, 'step1_passed')
    expect(db.getTask(downstream.id)?.status).toBe('pending')

    // verified unlocks downstream atomically
    db.updateTaskVerificationStatus(m2Upstream.id, 'verified')
    expect(db.getTask(downstream.id)?.status).toBe('ready')

    // Parallel git_worktree fan-in requires is_integration_node = 1
    const runWt = db.createRun({
      objective: 'wt-run',
      coordinatorHandle: 'term-wt',
      coordinatorPaneKey: null
    })
    const wt1 = db.createTask({ runId: runWt.id, spec: 'branch 1' })
    const wt2 = db.createTask({ runId: runWt.id, spec: 'branch 2' })
    db.db
      .prepare(
        "UPDATE tasks SET primary_surface_kind = 'git_worktree', verification_status = 'verified' WHERE id IN (?, ?)"
      )
      .run(wt1.id, wt2.id)
    const nonIntegrationFanIn = db.createTask({
      runId: runWt.id,
      spec: 'bad fan-in',
      deps: [wt1.id, wt2.id]
    })
    const integrationFanIn = db.createTask({
      runId: runWt.id,
      spec: 'good integration fan-in',
      deps: [wt1.id, wt2.id]
    })
    db.db.prepare('UPDATE tasks SET is_integration_node = 1 WHERE id = ?').run(integrationFanIn.id)

    db.updateTaskStatus(wt1.id, 'completed', 'ok')
    db.updateTaskStatus(wt2.id, 'completed', 'ok')
    expect(db.getTask(nonIntegrationFanIn.id)?.status).toBe('pending')
    expect(db.getTask(integrationFanIn.id)?.status).toBe('ready')
  })

  it('blocks closing a BotItem while linked asks are pending or verification evidence is incomplete', async () => {
    const { db } = createHarness()
    const runClose = db.createRun({
      objective: 'close-run',
      coordinatorHandle: 'term-close',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: runClose.id, spec: 'verify close guard' })
    db.db
      .prepare("UPDATE tasks SET mandate_tier = 'M2_REVERSIBLE_ROUTINE' WHERE id = ?")
      .run(task.id)
    const dispatch = createRootDispatch(db, task.id, 'term-w1')
    acquireFencedResourceLease(db, {
      askId: 'ask-open-1',
      dispatchId: dispatch.id,
      targetBot: 'bot-worker',
      targetChatId: 'chat-w1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:close-1'],
      slaTier: 'light'
    })

    const { openWork } = await inspectBotItemCloseGuard(
      [
        {
          kind: 'dispatch',
          ref: dispatch.id,
          latest: dispatch.id,
          title: 'worker',
          state: 'completed',
          host: null,
          startedAt: null,
          settledAt: null,
          report: null,
          pr: null
        }
      ],
      async () => null,
      Date.now,
      undefined,
      db
    )
    expect(openWork.pendingAsks).toHaveLength(1)
    expect(openWork.incompleteVerifications).toHaveLength(1)
    expect(() => assertBotItemCloseAllowed({ number: 12 }, 'done', openWork)).toThrow(
      /Pending ask|Incomplete verification/
    )
  })
})
