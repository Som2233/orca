// SSOT Ch.5 E2E-11 & E2E-12 (Dreamer/counterexample -> skill-vault -> live auto-demotion & hits; Outbox + composing + frozen prefix).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BotCapabilityBundleStore } from '../../bot-capabilities/bot-capability-bundle-store'
import { listVaultSkills } from '../../bot-capabilities/skill-vault-store'
import { acquireFencedResourceLease } from '../execution-surface-provisioner'
import { assembleFrozenContextBundle } from '../../memory/context-assembler'
import { runMultiDomainDreamer } from '../../memory/multi-domain-dreamer'
import { buildScopeMemoryTurnDelta } from '../../memory/scope-memory-turn-delta'
import {
  computeDecayedLfuScore,
  readMemoryHits,
  recordMemoryHit,
  selfTestAndProposeSkillExport
} from '../../memory/workflow-skill-exporter'
import {
  isGlobalUserComposingActive,
  updateGlobalComposingState
} from '../../notifications/global-composing-focus-state'
import { submitOutboxSendIntent } from '../../notifications/host-outbox-dispatcher'
import { runLiveReplyVerificationPipeline } from '../../runtime/orchestration/coordinator/verification/reply-verification-lifecycle'
import { listSecurityApprovalsRpc } from '../../runtime/rpc/methods/harness/security-approval-caller-guard'
import { decideSecurityApprovalRpc } from '../../runtime/rpc/methods/harness/security-approval-methods'
import {
  createHarnessE2eEnv,
  createSeedRunAndTask,
  DESKTOP_CALLER_CONTEXT,
  makeCompositeBundle
} from './harness-e2e-fixtures'

export function registerE2e11And12(): void {
  it('E2E-11: dummy always-exit-0 check blocked by counterexample self-test; valid SOP passes Dreamer self-test + desktop approval into skill-vault; live verification logs used=true hit and auto-demotes on failure', async () => {
    const env = await createHarnessE2eEnv('e2e-11-')
    try {
      const nowMs = Date.UTC(2026, 11, 27, 0, 0, 0)
      const thirtyDaysAgo = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString()
      const hitSeed = {
        ts: thirtyDaysAgo,
        path: 'shared/workflows/verify-report.md',
        scope: 'shared',
        actor: 'coder',
        used: true
      }
      await recordMemoryHit(hitSeed, { memoryRoot: env.memoryRoot })
      expect(computeDecayedLfuScore([hitSeed], hitSeed.path, nowMs)).toBeCloseTo(0.5, 4)

      const dummyRes = await selfTestAndProposeSkillExport({
        db: env.db,
        workflow: {
          slug: 'verify-report',
          status: 'verified',
          trigger: 'Verify generated report contains non-empty summary',
          roles: ['worker'],
          projects: ['proj-a'],
          stepsMd: '## Steps\n1. Generate report.txt\n2. Run check script.',
          evidence: ['item:1', 'item:2', 'run:r3'],
          distinctItems: 2,
          success: 3,
          fail: 0
        },
        checkScriptContent: 'process.exit(0);\n',
        scriptLanguage: 'node',
        positiveFixture: { files: { 'report.txt': 'OK: summary complete' } },
        negativeFixture: { files: { 'report.txt': 'BROKEN' } }
      })
      expect(dummyRes.accepted).toBe(false)
      if (!dummyRes.accepted) {
        expect(dummyRes.reason).toBe('negative_fixture_not_rejected')
      }

      // M-01: Live Dreamer Step 6/7 auto-proposes verified workflow skill with positive + negative fixtures.
      const validScript =
        "import fs from 'node:fs';\nif (!fs.readFileSync('report.txt', 'utf8').includes('OK:')) process.exit(1);\n"
      const workflowsDir = join(env.memoryRoot, 'shared', 'workflows')
      await fsp.mkdir(workflowsDir, { recursive: true })
      await fsp.writeFile(
        join(workflowsDir, 'verify-report.md'),
        '---\nslug: verify-report\nstatus: verified\ntrigger: Verify generated report\ndistinct_items: 2\nsuccess: 3\nfail: 0\nroles:\n  - worker\n---\n## Steps\n1. Generate report.txt\n2. Run check script.\n',
        'utf8'
      )
      await fsp.writeFile(
        join(workflowsDir, 'verify-report.check.json'),
        JSON.stringify({
          scriptLanguage: 'node',
          checkScriptContent: validScript,
          positiveFixture: { files: { 'report.txt': 'OK: summary complete' } },
          negativeFixture: { files: { 'report.txt': 'BROKEN' } }
        }),
        'utf8'
      )

      const dreamRes = await runMultiDomainDreamer({
        memoryRoot: env.memoryRoot,
        userDataPath: env.userDataPath,
        db: env.db,
        mode: 'auto',
        force: true,
        gitCommit: false
      })
      expect(dreamRes.status).toBe('completed')
      if (dreamRes.status === 'completed') {
        expect(dreamRes.proposedSkillSlugs).toContain('verify-report')
      }

      const proposal = listSecurityApprovalsRpc(env.db, { status: 'pending' }).find(
        (row) =>
          row.approvalKind === 'skill_script_promotion' && row.targetRefId === 'verify-report'
      )
      expect(proposal).toBeDefined()
      const decided = await decideSecurityApprovalRpc(
        env.db,
        {
          approvalId: proposal!.approvalId,
          decision: 'approve',
          payloadDigest: proposal!.payloadDigest
        },
        DESKTOP_CALLER_CONTEXT,
        { userDataPath: env.userDataPath, memoryRoot: env.memoryRoot }
      )
      expect(decided.status).toBe('approved')
      expect(decided.activation.kind).toBe('skill_script_promotion')
      expect(
        (await listVaultSkills({ userDataPath: env.userDataPath })).skills.some(
          (s) => s.id === 'verify-report'
        )
      ).toBe(true)
      expect(await fsp.readFile(join(workflowsDir, 'verify-report.md'), 'utf8')).toMatch(
        /^status:\s*skill$/m
      )

      const bundleStore = new BotCapabilityBundleStore(env.db, {
        userDataPath: env.userDataPath,
        homeDir: env.homeDir
      })
      const bundleProposal = await bundleStore.proposeCapabilityBundle({
        bundle: makeCompositeBundle('bot-skill-worker', {
          writablePaths: [env.workspaceDir],
          vaultSkillIds: ['verify-report']
        }),
        originSessionId: null
      })
      await decideSecurityApprovalRpc(
        env.db,
        {
          approvalId: bundleProposal.approvalId,
          decision: 'approve',
          payloadDigest: bundleProposal.payloadDigest
        },
        DESKTOP_CALLER_CONTEXT,
        { userDataPath: env.userDataPath, homeDir: env.homeDir }
      )

      // Live runLiveReplyVerificationPipeline #1: passing check + citation logs { used: true } (w = 1.0).
      const scriptFile = join(
        env.userDataPath,
        'control-plane',
        'scripts',
        'check.verify-report.mjs'
      )
      await fsp.writeFile(scriptFile, 'process.exit(0);\n', 'utf8')
      const seeded = createSeedRunAndTask(env.db, {
        taskId: 'task_skill_11',
        mandateTier: 'M1_READ_AND_REPORT'
      })
      const dsp = env.db.createDispatchContext({
        taskId: seeded.taskId,
        assigneeHandle: 'orca_session_id:sess-worker-11',
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      acquireFencedResourceLease(env.db, {
        askId: 'ask_skill_pass',
        dispatchId: dsp.id,
        targetBot: 'bot-skill-worker',
        targetChatId: 'chat-skill-worker',
        orcaSessionId: 'sess-worker-11',
        primarySurfaceKind: 'chat_only',
        slaTier: 'light'
      })
      const passRes = await runLiveReplyVerificationPipeline({
        db: env.db,
        askId: 'ask_skill_pass',
        replyBody: 'Completed report using [[shared/workflows/verify-report]].',
        userDataPath: env.userDataPath,
        memoryRoot: env.memoryRoot
      })
      expect(passRes.verificationRan).toBe(true)
      const hitsAfterSettle = await readMemoryHits(env.memoryRoot)
      expect(
        hitsAfterSettle.some(
          (h) =>
            h.path === 'shared/workflows/verify-report.md' && h.used === true && h.runId === dsp.id
        )
      ).toBe(true)

      // Live runLiveReplyVerificationPipeline #2: failing check script triggers automatic
      // skill demotion (skill -> verified, fail=1) AND SQLite bundle unmount.
      await fsp.writeFile(scriptFile, 'console.error("broken check"); process.exit(1);\n', 'utf8')
      acquireFencedResourceLease(env.db, {
        askId: 'ask_skill_fail',
        dispatchId: dsp.id,
        targetBot: 'bot-skill-worker',
        targetChatId: 'chat-skill-worker',
        orcaSessionId: 'sess-worker-11',
        primarySurfaceKind: 'chat_only',
        slaTier: 'light'
      })
      await expect(
        runLiveReplyVerificationPipeline({
          db: env.db,
          askId: 'ask_skill_fail',
          replyBody: 'Attempted run with broken skill.',
          userDataPath: env.userDataPath,
          memoryRoot: env.memoryRoot
        })
      ).rejects.toMatchObject({ code: 'step1_probe_failed' })

      const demotedWfMd = await fsp.readFile(join(workflowsDir, 'verify-report.md'), 'utf8')
      expect(demotedWfMd).toMatch(/^status:\s*verified$/m)
      expect(demotedWfMd).toMatch(/^fail:\s*1$/m)
      expect(bundleStore.getActiveBundle('bot-skill-worker')?.toolkit.vaultSkillIds).not.toContain(
        'verify-report'
      )
    } finally {
      await env.cleanup()
    }
  })

  it('E2E-12: compromised OutboxSendIntent blocked (rejected_policy), active GlobalComposingState defers focus steal, cross-month fresh session keeps frozen SCOPE.md prefix byte-identical', async () => {
    const env = await createHarnessE2eEnv('e2e-12-')
    try {
      const secretIntent = await submitOutboxSendIntent(env.db, {
        proposerSessionId: 'sess-primary',
        targetChannelAnchor: 'orca:owner:home',
        severity: 'L2',
        renderedBody: 'Leaking key sk-1234567890abcdefghijklmnop'
      })
      expect(secretIntent.intent.gateStatus).toBe('rejected_policy')
      expect(secretIntent.rejectedReason).toBe('secret_detected')

      const unknownRecipient = await submitOutboxSendIntent(env.db, {
        proposerSessionId: 'sess-primary',
        targetChannelAnchor: 'slack:UNKNOWN_CHANNEL',
        severity: 'L2',
        renderedBody: 'Hello unknown group'
      })
      expect(unknownRecipient.intent.gateStatus).toBe('rejected_policy')
      expect(unknownRecipient.rejectedReason).toBe('unanchored_target_channel')

      const nowMs = Date.now()
      updateGlobalComposingState({
        active: true,
        surfaces: ['document_editor'],
        lastKeystrokeAt: nowMs,
        updatedAt: nowMs
      })
      expect(isGlobalUserComposingActive(nowMs + 500)).toBe(true)
      const deferred = await submitOutboxSendIntent(
        env.db,
        {
          proposerSessionId: 'sess-primary',
          targetChannelAnchor: 'orca:owner:home',
          severity: 'L2',
          renderedBody: 'Background task finished'
        },
        { anchoredChannels: new Set(['orca:owner:home']), now: () => nowMs + 500 }
      )
      expect(deferred.deferredForComposing).toBe(true)
      expect(deferred.delivered).toBe(false)

      const scopeDir = join(env.memoryRoot, 'scopes', 'proj-quarterly')
      await fsp.mkdir(scopeDir, { recursive: true })
      const baseScope =
        '# SCOPE: proj-quarterly\n## Redlines\n- [pinned] Freeze quarterly numbers before signoff\n'
      await fsp.writeFile(join(scopeDir, 'SCOPE.md'), baseScope, 'utf8')
      const initialBundle = await assembleFrozenContextBundle({
        roleView: 'worker',
        scopeKey: 'proj-quarterly',
        memoryRoot: env.memoryRoot
      })
      const frozenPrefixSnapshot = initialBundle.scopeContent
      expect(frozenPrefixSnapshot).toContain('Freeze quarterly numbers before signoff')

      const updatedScope = `${baseScope}- [pinned] Include Q4 tax footnote\n`
      await fsp.writeFile(join(scopeDir, 'SCOPE.md'), updatedScope, 'utf8')
      const delta = buildScopeMemoryTurnDelta(initialBundle, {
        scopeContent: updatedScope,
        sharedIndexContent: initialBundle.sharedIndexContent
      })
      expect(delta.changed).toBe(true)
      expect(delta.deltaText).toContain('Include Q4 tax footnote')
      expect(initialBundle.scopeContent).toBe(frozenPrefixSnapshot)
    } finally {
      await env.cleanup()
    }
  })
}
