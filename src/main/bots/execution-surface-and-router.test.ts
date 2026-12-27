import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { assembleUniversalDispatchSpec } from './bot-dispatch-spec-assembler'
import {
  evaluateFourDimCapabilityRoute,
  evaluateL1AnchorGate,
  MAX_REASSIGNMENTS
} from './bot-four-layer-router'
import { ExecutionSurfaceProvisioner, SLA_TIER_DEADLINE_MS } from './execution-surface-provisioner'

function makeBundle(
  botId: string,
  overrides: Partial<BotCapabilityBundle> = {}
): BotCapabilityBundle {
  return {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: 'General ops worker',
      accepts: ['account_audit'],
      excludes: ['frontend_ui'],
      slaTier: 'routine_ops'
    },
    toolkit: {
      cliMode: 'allowlist_hooked',
      authorizedCliCommands: ['cloud-cli'],
      relayMcpServers: ['ops-mcp'],
      vaultSkillIds: ['audit-skill']
    },
    mountsAndLocks: {
      readOnlyPaths: ['/docs/specs'],
      writablePaths: ['/docs/reports'],
      worktreeRepos: ['repo-core'],
      exclusiveResources: ['resource:acct-1'],
      secretGrants: []
    },
    policyAndProbes: {
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: ['no_secret_leak', 'stateful_ops_receipt']
    },
    ...overrides
  }
}

describe('ExecutionSurfaceProvisioner, L1/L4 router & spec assembler (SRC-07, SRC-08)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces single surface_lock_key and exact §2.4.1 lease_epoch truth table transitions', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const provisioner = new ExecutionSurfaceProvisioner(db)

      // Multiple exclusive resources on one dispatch are rejected
      expect(() =>
        provisioner.acquireLease({
          askId: 'ask_multi',
          targetBot: 'bot-a',
          targetChatId: 'chat_1',
          primarySurfaceKind: 'exclusive_resource',
          exclusiveResources: ['resource:acct-1', 'resource:acct-2'],
          slaTier: 'routine_ops',
          now: 1000
        })
      ).toThrow(/at most one exclusive/i)

      // Initial dispatch -> active (epoch 1), honoring slaOverrideMs
      const leased = provisioner.acquireLease({
        askId: 'ask_1',
        dispatchId: 'ctx_1',
        targetBot: 'bot-a',
        targetChatId: 'chat_1',
        boundTurnId: 'turn_1',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:acct-1'],
        slaTier: 'routine_ops',
        slaOverrideMs: 123_456,
        now: 1000
      })
      expect(leased).toMatchObject({
        state: 'active',
        boundTurnId: 'turn_1',
        leaseEpoch: 1,
        surfaceLockKey: 'resource:acct-1',
        slaDeadlineAt: 124_456
      })

      // Concurrent dispatch on same lock key is blocked
      expect(() =>
        provisioner.acquireLease({
          askId: 'ask_conflict',
          targetBot: 'bot-b',
          targetChatId: 'chat_2',
          primarySurfaceKind: 'exclusive_resource',
          exclusiveResources: ['resource:acct-1'],
          slaTier: 'light',
          now: 2000
        })
      ).toThrow(/already held/i)

      // pauseForAuthChallenge -> paused_auth_challenge, bound_turn_id=NULL, epoch=2, lock stays held
      const paused = provisioner.pauseForAuthChallenge('ask_1', 3000)
      expect(paused).toMatchObject({
        state: 'paused_auth_challenge',
        boundTurnId: null,
        leaseEpoch: 2
      })
      expect(() =>
        provisioner.acquireLease({
          askId: 'ask_while_paused',
          targetBot: 'bot-b',
          targetChatId: 'chat_2',
          primarySurfaceKind: 'exclusive_resource',
          exclusiveResources: ['resource:acct-1'],
          slaTier: 'light',
          now: 3500
        })
      ).toThrow(/already held/i)

      // resumeFromAuthChallenge -> active, new turn bound, epoch=3
      const resumed = provisioner.resumeFromAuthChallenge('ask_1', {
        boundTurnId: 'turn_2',
        now: 4000
      })
      expect(resumed).toMatchObject({
        state: 'active',
        boundTurnId: 'turn_2',
        leaseEpoch: 3
      })

      // resolveLease -> resolved, bound_turn_id=NULL, epoch=4, lock released
      const resolved = provisioner.resolveLease('ask_1', 5000)
      expect(resolved).toMatchObject({
        state: 'resolved',
        boundTurnId: null,
        leaseEpoch: 4
      })

      // New dispatch on the same lock key succeeds with epoch = max + 1 = 5
      const next = provisioner.acquireLease({
        askId: 'ask_2',
        targetBot: 'bot-b',
        targetChatId: 'chat_2',
        boundTurnId: 'turn_3',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:acct-1'],
        slaTier: 'light',
        now: 6000
      })
      expect(next).toMatchObject({
        state: 'active',
        leaseEpoch: 5,
        slaDeadlineAt: 6000 + SLA_TIER_DEADLINE_MS.light
      })

      // escalateUnverifiableSla -> escalated, bound_turn_id=NULL, epoch=6
      const escalated = provisioner.escalateUnverifiableSla('ask_2', 7000)
      expect(escalated).toMatchObject({
        state: 'escalated',
        boundTurnId: null,
        leaseEpoch: 6
      })
    } finally {
      db.close()
    }
  })

  it('stages writable files in .orca-staging/<dispatchId>/ and commits atomically while rejecting symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-staging-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const outDir = join(root, 'reports')
    const outsideFile = join(root, 'secret.txt')
    await Promise.all([
      mkdir(homeDir, { recursive: true }),
      mkdir(userDataPath, { recursive: true }),
      mkdir(outDir, { recursive: true }),
      writeFile(outsideFile, 'outside-secret', 'utf8')
    ])

    const db = new OrchestrationDb(':memory:')
    try {
      const provisioner = new ExecutionSurfaceProvisioner(db, { homeDir, userDataPath })
      const { stagingDir } = await provisioner.prepareStaging(outDir, 'ctx_100')
      await mkdir(join(stagingDir, 'sub'), { recursive: true })
      await writeFile(join(stagingDir, 'sub', 'report.md'), '# Report\nOK\n', 'utf8')

      const committed = await provisioner.commitStaging(outDir, 'ctx_100')
      expect(committed.committedFiles.length).toBe(1)
      expect(await readFile(join(outDir, 'sub', 'report.md'), 'utf8')).toBe('# Report\nOK\n')

      // Symlink inside staging directory is rejected
      const second = await provisioner.prepareStaging(outDir, 'ctx_101')
      let createdLink = false
      try {
        await symlink(outsideFile, join(second.stagingDir, 'leak.txt'))
        createdLink = true
      } catch {
        createdLink = false
      }
      if (createdLink) {
        await expect(provisioner.commitStaging(outDir, 'ctx_101')).rejects.toThrow(/symlink/i)
      }
    } finally {
      db.close()
    }
  })

  it('evaluates L1 anchor gate, L4 4D intersection (zero engine filtering), multi-resource split, and MAX_REASSIGNMENTS=2 breaker', () => {
    const binding = {
      anchorType: 'slack_thread' as const,
      anchorKey: 'T01:C01:123',
      ownerPrincipal: 'orca:owner',
      allowedPrincipals: ['slack:T01:U01'],
      boundMandateTier: 'M1_READ_AND_REPORT' as const,
      targetBot: 'bot-ops',
      targetChatId: 'chat_1'
    }

    // Unauthorized sender downgrades to external context
    expect(
      evaluateL1AnchorGate(
        { normalizedPrincipal: 'slack:T01:U99', verbatimText: 'Show status' },
        binding
      )
    ).toEqual({
      action: 'downgrade_external_context',
      trust: 'external',
      reason: 'sender_not_in_allowed_principals'
    })

    // Authorized sender within bound mandate continues worker chat
    expect(
      evaluateL1AnchorGate(
        { normalizedPrincipal: 'slack:T01:U01', verbatimText: 'Show account status' },
        binding
      )
    ).toMatchObject({
      action: 'continue_worker_chat',
      lockedMandateTier: 'M1_READ_AND_REPORT'
    })

    // Authorized sender requesting higher mandate forces handback (no in-place escalation)
    expect(
      evaluateL1AnchorGate(
        { normalizedPrincipal: 'slack:T01:U01', verbatimText: 'Please delete the billing account' },
        binding
      )
    ).toEqual({
      action: 'host_forced_handback',
      reason: 'heuristic_exceeds_bound_mandate',
      requiredTier: 'M3_HIGH_IMPACT_GATED'
    })

    const botA = makeBundle('bot-a')
    const botB = makeBundle('bot-b', {
      routingCard: {
        summary: 'Secondary account auditor',
        accepts: ['account_audit'],
        excludes: [],
        slaTier: 'routine_ops'
      }
    })

    // Multi-resource request splits deterministically into single-resource subtasks
    const split = evaluateFourDimCapabilityRoute(
      {
        requiredMandateTier: 'M2_REVERSIBLE_ROUTINE',
        requiredExclusiveResources: ['resource:acct-1', 'resource:acct-2']
      },
      [botA, botB]
    )
    expect(split.action).toBe('split_single_resource_subtasks')
    if (split.action === 'split_single_resource_subtasks') {
      expect(split.subtasks.map((s) => s.exclusiveResource)).toEqual([
        'resource:acct-1',
        'resource:acct-2'
      ])
    }

    // Excludes filter narrows 2 candidates -> 1 direct dispatch
    const direct = evaluateFourDimCapabilityRoute(
      {
        requiredMandateTier: 'M2_REVERSIBLE_ROUTINE',
        requiredExclusiveResources: ['resource:acct-1'],
        requiredCliCommands: ['cloud-cli'],
        signals: ['frontend_ui']
      },
      [botA, botB]
    )
    expect(direct.action).toBe('direct_dispatch')
    if (direct.action === 'direct_dispatch') {
      expect(direct.candidate.botId).toBe('bot-b')
    }

    // 2 matching candidates -> closed_set_disambiguation
    const disambiguate = evaluateFourDimCapabilityRoute(
      {
        requiredMandateTier: 'M2_REVERSIBLE_ROUTINE',
        requiredExclusiveResources: ['resource:acct-1'],
        signals: ['account_audit'],
        reassignmentCount: 1
      },
      [botA, botB]
    )
    expect(disambiguate.action).toBe('closed_set_disambiguation')

    // Circuit breaker trips at MAX_REASSIGNMENTS = 2 with zero off-by-one
    expect(MAX_REASSIGNMENTS).toBe(2)
    expect(
      evaluateFourDimCapabilityRoute(
        {
          requiredMandateTier: 'M1_READ_AND_REPORT',
          reassignmentCount: 2
        },
        [botA]
      )
    ).toEqual({
      action: 'escalate_circuit_breaker',
      reason: 'max_reassignments_reached',
      reassignmentCount: 2
    })
  })

  it('builds a 5-section universal dispatch spec preserving verbatim text unmodified', () => {
    const verbatim = 'Check `quota` for $ENV & keep "exact" spacing:\n  line 2\twith tab!'
    const spec = assembleUniversalDispatchSpec({
      executionSurfaceKind: 'exclusive_resource',
      executionSurfaceTarget: 'resource:acct-1',
      scopeKey: 'acct-cloud-01',
      mandateTier: 'M2_REVERSIBLE_ROUTINE',
      verbatimRequest: verbatim,
      activeConstraints: ['Stay within M2_REVERSIBLE_ROUTINE'],
      scopeRedlines: ['Never rotate prod credentials without M3 grant'],
      mountedResources: {
        surfaceLockKey: 'resource:acct-1',
        writablePaths: ['/docs/reports']
      },
      verificationProbes: ['no_secret_leak', 'stateful_ops_receipt'],
      recommendedWorkflows: ['[[shared/workflows/account-audit]]']
    })
    expect(spec).toContain('## 1. Verbatim Owner / Trigger Request (Immutable)')
    expect(spec).toContain('## 2. Active Constraints & Mandate')
    expect(spec).toContain('## 3. Scope Redlines')
    expect(spec).toContain('## 4. Mounted Resources & Verification Probes')
    expect(spec).toContain('## 5. Relevant Memory & Workflow Pointers')
    expect(spec).toContain(verbatim)
  })
})
