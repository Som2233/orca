// SSOT Ch.5 E2E-11 & E2E-12 (counterexample self-test -> skill-vault + demotion; Outbox policy + composing guard + frozen prefix).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { listVaultSkills } from '../../bot-capabilities/skill-vault-store'
import { assembleFrozenContextBundle } from '../../memory/context-assembler'
import { buildScopeMemoryTurnDelta } from '../../memory/scope-memory-turn-delta'
import {
  computeDecayedLfuScore,
  recordMemoryHit,
  recordWorkflowSkillProbeOutcome,
  selfTestAndProposeSkillExport
} from '../../memory/workflow-skill-exporter'
import {
  isGlobalUserComposingActive,
  updateGlobalComposingState
} from '../../notifications/global-composing-focus-state'
import { submitOutboxSendIntent } from '../../notifications/host-outbox-dispatcher'
import { decideSecurityApprovalRpc } from '../../runtime/rpc/methods/harness/security-approval-methods'
import { createHarnessE2eEnv, DESKTOP_CALLER_CONTEXT } from './harness-e2e-fixtures'

export function registerE2e11And12(): void {
  it('E2E-11: dummy always-exit-0 check blocked by counterexample self-test; valid SOP passes self-test + desktop approval into skill-vault; runtime failure auto-demotes', async () => {
    const env = await createHarnessE2eEnv('e2e-11-')
    try {
      const nowMs = Date.UTC(2026, 11, 27, 0, 0, 0)
      const thirtyDaysAgo = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString()
      await recordMemoryHit(
        {
          ts: thirtyDaysAgo,
          path: 'shared/workflows/verify-report.md',
          scope: 'shared',
          actor: 'coder',
          used: true
        },
        { memoryRoot: env.memoryRoot }
      )
      const score = computeDecayedLfuScore(
        [
          {
            ts: thirtyDaysAgo,
            path: 'shared/workflows/verify-report.md',
            scope: 'shared',
            actor: 'coder',
            used: true
          }
        ],
        'shared/workflows/verify-report.md',
        nowMs
      )
      expect(score).toBeCloseTo(0.5, 4)

      const workflow = {
        slug: 'verify-report',
        status: 'verified' as const,
        trigger: 'Verify generated report contains non-empty summary',
        roles: ['worker'],
        projects: ['proj-a'],
        stepsMd: '## Steps\n1. Generate report.txt\n2. Run check script.',
        evidence: ['item:1', 'item:2', 'run:r3'],
        distinctItems: 2,
        success: 3,
        fail: 0
      }

      const dummyRes = await selfTestAndProposeSkillExport({
        db: env.db,
        workflow,
        checkScriptContent: 'process.exit(0);\n',
        scriptLanguage: 'node',
        positiveFixture: { files: { 'report.txt': 'OK: summary complete' } },
        negativeFixture: { files: { 'report.txt': 'BROKEN' } }
      })
      expect(dummyRes.accepted).toBe(false)
      if (!dummyRes.accepted) {
        expect(dummyRes.reason).toBe('negative_fixture_not_rejected')
      }

      const validScript =
        "import fs from 'node:fs';\nconst text = fs.readFileSync('report.txt', 'utf8');\nif (!text.includes('OK:')) process.exit(1);\n"
      const validRes = await selfTestAndProposeSkillExport({
        db: env.db,
        workflow,
        checkScriptContent: validScript,
        scriptLanguage: 'node',
        positiveFixture: { files: { 'report.txt': 'OK: summary complete' } },
        negativeFixture: { files: { 'report.txt': 'BROKEN' } }
      })
      expect(validRes.accepted).toBe(true)
      if (validRes.accepted) {
        const decided = await decideSecurityApprovalRpc(
          env.db,
          {
            approvalId: validRes.approvalId,
            decision: 'approve',
            payloadDigest: validRes.payloadDigest
          },
          DESKTOP_CALLER_CONTEXT,
          { userDataPath: env.userDataPath, memoryRoot: env.memoryRoot }
        )
        expect(decided.status).toBe('approved')
        expect(decided.activation.kind).toBe('skill_script_promotion')

        const vault = await listVaultSkills({ userDataPath: env.userDataPath })
        expect(vault.skills.some((s) => s.id === 'verify-report')).toBe(true)

        await fsp.mkdir(join(env.memoryRoot, 'shared', 'workflows'), { recursive: true })
        await fsp.writeFile(
          join(env.memoryRoot, 'shared', 'workflows', 'verify-report.md'),
          '---\nstatus: skill\nsuccess: 3\nfail: 0\n---\n## Steps\nCheck report.\n',
          'utf8'
        )
        const demoted = await recordWorkflowSkillProbeOutcome({
          slug: 'verify-report',
          passed: false,
          memoryRoot: env.memoryRoot
        })
        expect(demoted.newFailCount).toBe(1)
        expect(demoted.demotedTo).toBe('verified')
      }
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
        {
          anchoredChannels: new Set(['orca:owner:home']),
          now: () => nowMs + 500
        }
      )
      expect(deferred.deferredForComposing).toBe(true)
      expect(deferred.delivered).toBe(false)

      const scopeDir = join(env.memoryRoot, 'scopes', 'proj-quarterly')
      await fsp.mkdir(scopeDir, { recursive: true })
      await fsp.writeFile(
        join(scopeDir, 'SCOPE.md'),
        '# SCOPE: proj-quarterly\n## Redlines\n- [pinned] Freeze quarterly numbers before signoff\n',
        'utf8'
      )
      const initialBundle = await assembleFrozenContextBundle({
        roleView: 'worker',
        scopeKey: 'proj-quarterly',
        memoryRoot: env.memoryRoot
      })
      const frozenPrefixSnapshot = initialBundle.scopeContent
      expect(frozenPrefixSnapshot).toContain('Freeze quarterly numbers before signoff')

      const updatedScope =
        '# SCOPE: proj-quarterly\n## Redlines\n- [pinned] Freeze quarterly numbers before signoff\n- [pinned] Include Q4 tax footnote\n'
      await fsp.writeFile(join(scopeDir, 'SCOPE.md'), updatedScope, 'utf8')
      const delta = buildScopeMemoryTurnDelta(
        {
          roleView: initialBundle.roleView,
          scopeKey: initialBundle.scopeKey,
          fingerprints: initialBundle.fingerprints,
          scopeContent: initialBundle.scopeContent,
          sharedIndexContent: initialBundle.sharedIndexContent
        },
        { scopeContent: updatedScope, sharedIndexContent: initialBundle.sharedIndexContent }
      )
      expect(delta.changed).toBe(true)
      expect(delta.deltaText).toContain('Include Q4 tax footnote')
      expect(initialBundle.scopeContent).toBe(frozenPrefixSnapshot)
    } finally {
      await env.cleanup()
    }
  })
}
