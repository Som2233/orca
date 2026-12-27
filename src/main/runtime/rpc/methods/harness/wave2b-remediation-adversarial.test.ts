// Adversarial regression suite for Wave 2B blind-audit remediation (B-01 2B side, M-01, M-03, M-04, M-05, m-01, m-02).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { watchAndDeliverBotRun } from '../../../../automations/bot-run-watch-delivery'
import { computeCanonicalPayloadDigest } from '../../../../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../../../../bot-capabilities/security-approval-verification'
import { deliver } from '../../../../bots/bot-chat-delivery'
import {
  ContextWaterlineGuard,
  PRIMARY_IDLE_ROTATION_MS
} from '../../../../bots/bot-context-waterline-guard'
import { PrimaryContextWaterlineScheduler } from '../../../../bots/bot-context-waterline-scheduler'
import {
  enqueueBackgroundSessionSend,
  primaryInboxPriorityScheduler
} from '../../../../bots/bot-primary-priority-scheduler'
import { createBotTurnContext } from '../../../../bots/bot-turn-context'
import { stampSessionTaintedExternal } from '../../../../bots/external-taint-lease-stamp'
import {
  executeZeroContextHostBypass,
  resolveVerifiedReplyTrack34Bypass
} from '../../../../bots/four-track-session-router'
import {
  GLOBAL_COMPOSING_STALE_TTL_MS,
  isGlobalUserComposingActive,
  resetGlobalComposingState,
  updateGlobalComposingState
} from '../../../../notifications/global-composing-focus-state'
import {
  HostOutboxDispatcher,
  submitOutboxSendIntent
} from '../../../../notifications/host-outbox-dispatcher'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { StructuredMailBurstWait } from '../../../orchestration/mailbox/structured-mail/structured-mail-coalesce'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../callers/rpc-caller-identity'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken
} from '../../dispatch/caller-session-token-registry'
import { HARNESS_RPC_METHODS } from './harness-rpc-methods'
import { decideSecurityApprovalRpc } from './security-approval-methods'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTestDb() {
  const dir = makeTempDir('orca-w2b-remed-')
  const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
  return { dir, db }
}

afterEach(() => {
  resetGlobalComposingState()
  clearSessionCallerTokenRegistry()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Wave 2B blind-audit remediation adversarial tests', () => {
  it('M-01: skill_script_promotion writes skill-vault + control-plane/scripts and reverts to pending on symlink/invalid source', async () => {
    const { dir, db } = makeTestDb()
    const userDataPath = join(dir, 'user-data')
    const validSource = join(dir, 'valid-skill')
    const symlinkedSource = join(dir, 'symlinked-skill')
    const outsideSecret = join(dir, 'outside-secret.txt')
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(validSource, { recursive: true })
    mkdirSync(symlinkedSource, { recursive: true })
    writeFileSync(join(validSource, 'SKILL.md'), '# Valid Skill\nRuns check.\n', 'utf8')
    writeFileSync(join(validSource, 'check.mjs'), 'console.log("passed")\n', 'utf8')
    writeFileSync(join(symlinkedSource, 'SKILL.md'), '# Symlink Trap\n', 'utf8')
    writeFileSync(outsideSecret, 'TOP_SECRET', 'utf8')
    const now = 1_700_000_000_000

    try {
      const okPayload = {
        kind: 'skill_script_promotion',
        slug: 'ops-audit',
        sourceDir: validSource
      }
      const okDigest = computeCanonicalPayloadDigest(okPayload)
      insertPendingSecurityApproval(db, {
        approvalId: 'apr_ok_promo',
        approvalKind: 'skill_script_promotion',
        targetRefId: 'ops-audit',
        payloadDigest: okDigest,
        decisionCardJson: JSON.stringify(okPayload),
        expiresAt: now + 60_000,
        createdAt: now
      })
      const okRes = await decideSecurityApprovalRpc(
        db,
        { approvalId: 'apr_ok_promo', decision: 'approve', payloadDigest: okDigest },
        { caller: DESKTOP_RPC_CALLER },
        { now: () => now, userDataPath }
      )
      expect(okRes.status).toBe('approved')
      const vaultMd = join(userDataPath, 'skill-vault', 'ops-audit', 'SKILL.md')
      const checkScript = join(userDataPath, 'control-plane', 'scripts', 'check.ops-audit.mjs')
      expect(existsSync(vaultMd)).toBe(true)
      expect(readFileSync(vaultMd, 'utf8')).toContain('Valid Skill')
      expect(existsSync(checkScript)).toBe(true)

      let symlinkCreated = false
      try {
        symlinkSync(outsideSecret, join(symlinkedSource, 'leak.txt'))
        symlinkCreated = true
      } catch {
        // Windows environments without Developer Mode symlink privilege still validate interpreter/slug checks below.
      }
      if (symlinkCreated) {
        const symPayload = {
          kind: 'skill_script_promotion',
          slug: 'sym-trap',
          sourceDir: symlinkedSource
        }
        const symDigest = computeCanonicalPayloadDigest(symPayload)
        insertPendingSecurityApproval(db, {
          approvalId: 'apr_sym_trap',
          approvalKind: 'skill_script_promotion',
          targetRefId: 'sym-trap',
          payloadDigest: symDigest,
          decisionCardJson: JSON.stringify(symPayload),
          expiresAt: now + 60_000,
          createdAt: now
        })
        await expect(
          decideSecurityApprovalRpc(
            db,
            { approvalId: 'apr_sym_trap', decision: 'approve', payloadDigest: symDigest },
            { caller: DESKTOP_RPC_CALLER },
            { now: () => now, userDataPath }
          )
        ).rejects.toMatchObject({ code: 'invalid_skill_promotion_source' })
        const row = db.db
          .prepare('SELECT status FROM security_approval_requests WHERE approval_id = ?')
          .get('apr_sym_trap')
        expect(row?.status).toBe('pending')
        expect(existsSync(join(userDataPath, 'skill-vault', 'sym-trap'))).toBe(false)
      }

      const badPayload = {
        kind: 'skill_script_promotion',
        slug: 'bad-interp',
        skillMarkdown: '# Bad',
        checkScriptContent: 'echo hi',
        checkScriptName: 'check.sh',
        interpreter: 'cmd.exe'
      }
      const badDigest = computeCanonicalPayloadDigest(badPayload)
      insertPendingSecurityApproval(db, {
        approvalId: 'apr_bad_interp',
        approvalKind: 'skill_script_promotion',
        targetRefId: 'bad-interp',
        payloadDigest: badDigest,
        decisionCardJson: JSON.stringify(badPayload),
        expiresAt: now + 60_000,
        createdAt: now
      })
      await expect(
        decideSecurityApprovalRpc(
          db,
          { approvalId: 'apr_bad_interp', decision: 'approve', payloadDigest: badDigest },
          { caller: DESKTOP_RPC_CALLER },
          { now: () => now, userDataPath }
        )
      ).rejects.toMatchObject({ code: 'invalid_skill_promotion_script' })
      const badRow = db.db
        .prepare('SELECT status FROM security_approval_requests WHERE approval_id = ?')
        .get('apr_bad_interp')
      expect(badRow?.status).toBe('pending')
      expect(existsSync(join(userDataPath, 'skill-vault', 'bad-interp'))).toBe(false)
    } finally {
      db.close()
    }
  })

  it('M-03: stale composing state expires at t0 + 1h and bounded failsafe timer flushes L2 outbox automatically', async () => {
    const { db } = makeTestDb()
    const delivered: string[] = []
    const t0 = 1_700_000_000_000
    try {
      updateGlobalComposingState(
        { active: true, surfaces: ['chat_input'], lastKeystrokeAt: t0, updatedAt: t0 },
        { ttlMs: 0 }
      )
      expect(isGlobalUserComposingActive(t0 + GLOBAL_COMPOSING_STALE_TTL_MS - 1)).toBe(true)
      expect(isGlobalUserComposingActive(t0 + 3_600_000)).toBe(false)

      const staleCheck = await submitOutboxSendIntent(
        db,
        {
          proposerSessionId: 'sess-stale',
          targetChannelAnchor: 'owner_dm:primary',
          severity: 'L2',
          renderedBody: 'Must not stay wedged after 1 hour'
        },
        {
          anchoredChannels: new Set(['owner_dm:primary']),
          now: () => t0 + 3_600_000,
          deliver: (intent) => {
            delivered.push(intent.renderedBody)
          }
        }
      )
      expect(staleCheck.deferredForComposing).toBe(false)
      expect(staleCheck.delivered).toBe(true)

      const liveDelivered: string[] = []
      const dispatcher = new HostOutboxDispatcher(db, {
        anchoredChannels: new Set(['owner_dm:primary']),
        deliver: (intent) => {
          liveDelivered.push(intent.renderedBody)
        }
      })
      const nowLive = Date.now()
      updateGlobalComposingState(
        {
          active: true,
          surfaces: ['document_editor'],
          lastKeystrokeAt: nowLive,
          updatedAt: nowLive
        },
        { ttlMs: 30 }
      )
      const deferred = await dispatcher.submit({
        proposerSessionId: 'sess-live',
        targetChannelAnchor: 'owner_dm:primary',
        severity: 'L2',
        renderedBody: 'Auto-flushed on composing TTL expiry'
      })
      expect(deferred.deferredForComposing).toBe(true)
      expect(liveDelivered).toEqual([])

      await vi.waitFor(
        () => {
          expect(liveDelivered).toEqual(['Auto-flushed on composing TTL expiry'])
        },
        { timeout: 1_000 }
      )
      dispatcher.dispose()
    } finally {
      db.close()
    }
  })

  it('m-02: harness.approvals.list guards callers and harness.outbox.submit derives proposerSessionId & taintedExternal from auth + SQLite', async () => {
    const { db } = makeTestDb()
    const listMethod = HARNESS_RPC_METHODS.find((m) => m.name === 'harness.approvals.list')!
    const outboxMethod = HARNESS_RPC_METHODS.find((m) => m.name === 'harness.outbox.submit')!
    try {
      const runtimeStub = { getOrchestrationDb: () => db }
      await expect(
        listMethod.handler(
          { status: 'pending' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context stub for caller guard test.
          { runtime: runtimeStub, caller: LOCAL_CLI_RPC_CALLER } as never
        )
      ).rejects.toMatchObject({ code: 'approval_caller_forbidden' })

      const desktopListed = await listMethod.handler(
        { status: 'pending' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal desktop RPC context stub.
        { runtime: runtimeStub, caller: DESKTOP_RPC_CALLER } as never
      )
      expect(desktopListed).toEqual({ approvals: [] })

      // M-03: harness.supervisor.snapshot must enforce the same high-assurance caller guard as harness.approvals.list.
      const snapshotMethod = HARNESS_RPC_METHODS.find(
        (m) => m.name === 'harness.supervisor.snapshot'
      )!
      await expect(
        snapshotMethod.handler(
          {},
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal local-cli RPC context stub.
          { runtime: runtimeStub, caller: LOCAL_CLI_RPC_CALLER } as never
        )
      ).rejects.toMatchObject({ code: 'approval_caller_forbidden' })
      await expect(
        snapshotMethod.handler(
          {},
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot-share RPC context stub.
          {
            runtime: runtimeStub,
            caller: { kind: 'paired-device', deviceId: 'dev-mate' },
            clientKind: 'mobile',
            callerScope: { kind: 'bot-share', accountId: 'acct-mate', botId: 'bot-1' }
          } as never
        )
      ).rejects.toMatchObject({ code: 'approval_caller_forbidden' })
      const desktopSnapshot = await snapshotMethod.handler(
        {},
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal desktop RPC context stub.
        { runtime: runtimeStub, caller: DESKTOP_RPC_CALLER } as never
      )
      expect(desktopSnapshot.pendingApprovals).toEqual([])

      await expect(
        outboxMethod.handler(
          {
            proposerSessionId: 'spoofed-session',
            targetChannelAnchor: 'slack_thread:T1:C1',
            severity: 'L0',
            renderedBody: 'hi'
          },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal unauthenticated agent RPC context stub.
          { runtime: runtimeStub, caller: LOCAL_CLI_RPC_CALLER } as never
        )
      ).rejects.toMatchObject({ code: 'invalid_caller_token' })

      db.db
        .prepare(
          `INSERT INTO scope_anchor_bindings (
             anchor_type, anchor_key, owner_principal, allowed_principals_json,
             bound_mandate_tier, target_bot, target_chat_id, status, updated_at
           ) VALUES ('slack_thread', 'T1:C1', 'orca:owner', '["orca:owner"]', 'M2_REVERSIBLE_ROUTINE', 'bot-1', 'chat-1', 'active', '2026-12-27T00:00:00Z')`
        )
        .run()
      const issued = issueSessionCallerToken({
        orcaSessionId: 'real-tainted-session',
        processIncarnation: 'inc-1',
        botId: 'worker-1'
      })
      stampSessionTaintedExternal(db, {
        orcaSessionId: 'real-tainted-session',
        targetBotId: 'worker-1'
      })

      const submitted = await outboxMethod.handler(
        {
          proposerSessionId: 'spoofed-clean-session',
          targetChannelAnchor: 'slack_thread:T1:C1',
          severity: 'L0',
          renderedBody: 'Status note',
          taintedExternal: false
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal authenticated agent RPC context stub.
        {
          runtime: runtimeStub,
          caller: LOCAL_CLI_RPC_CALLER,
          sessionCallerToken: issued.token
        } as never
      )
      expect(submitted.intent.proposerSessionId).toBe('real-tainted-session')
      expect(submitted.intent.taintedExternal).toBe(true)
    } finally {
      db.close()
    }
  })

  it('B-01 & M-05: REJECT blocks Track 3/4 bypass, executeZeroContextHostBypass promotes DAG --deps, watchAndDeliverBotRun honors isBotPrimary, and StructuredMailBurstWait flushes & disposes', async () => {
    const { db } = makeTestDb()
    try {
      const run = db.createRun({
        objective: 'DAG Promotion Run',
        coordinatorHandle: 'coord-1',
        coordinatorPaneKey: null
      })
      const upstream = db.createTask({
        runId: run.id,
        spec: 'Track 3 cron upstream'
      })
      const downstream = db.createTask({
        runId: run.id,
        spec: 'Downstream task depending on upstream',
        deps: [upstream.id]
      })
      expect(db.getTask(downstream.id)?.status).toBe('pending')

      db.recordBotConversationActsFor('cron-ephemeral-1', {
        actsFor: [],
        automationId: 'auto-cron-1'
      })
      expect(() =>
        resolveVerifiedReplyTrack34Bypass({
          db,
          recipientSessionId: 'cron-ephemeral-1',
          askId: 'ask-reject-1',
          verifiedReply: { verdict: { verdict: 'REJECT', reasons: ['missing screenshot'] } },
          artifacts: []
        })
      ).toThrow(/Verifier rejected reply: missing screenshot/)

      executeZeroContextHostBypass(db, {
        taskId: upstream.id,
        mandateTier: 'M1_READ_AND_REPORT',
        artifacts: []
      })
      expect(db.getTask(upstream.id)?.status).toBe('completed')
      expect(db.getTask(upstream.id)?.verification_status).toBe('step1_passed')
      expect(db.getTask(downstream.id)?.status).toBe('ready')

      const deliveredTargets: { runsIn: string; letBotReact: boolean | undefined }[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot fixture without harnessRole.
      const primaryWithoutRole = {
        id: 'bot-primary-plain',
        name: 'Primary',
        agent: 'claude',
        folderWorkspaceId: 'folder-1',
        createdAt: 1,
        updatedAt: 1
      } as unknown as Bot
      await watchAndDeliverBotRun({
        turns: { next: async () => ({ outcome: 'success', message: 'ok' }), dispose: () => {} },
        send: { sessionId: 'sess-auto', clientMessageId: 'msg-1', fingerprint: 'fp-1' },
        results: {
          deliver: async (result) => {
            deliveredTargets.push({
              runsIn: result.target.runsIn,
              letBotReact: result.target.letBotReact
            })
            return { status: 'completed' }
          }
        },
        sessions: { release: async () => {} },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Automation fixture for policy check.
        automation: {
          id: 'auto-1',
          name: 'Nightly',
          bot: { botId: 'bot-primary-plain', runsIn: 'chat', resultsTo: 'chat', letBotReact: true }
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomationRun fixture.
        run: { id: 'run-auto-1', trigger: 'scheduled', scheduledFor: 1000 } as never,
        bot: primaryWithoutRole,
        primaryBotId: 'bot-primary-plain',
        runsIn: 'chat',
        resultsTo: 'chat',
        ownsConversation: false
      })
      expect(deliveredTargets).toEqual([{ runsIn: 'new', letBotReact: false }])

      const flushedBatches: string[][] = []
      const redriven: string[] = []
      const burst = new StructuredMailBurstWait({
        idle: async () => true,
        redrive: (handle) => redriven.push(handle),
        getDb: () => db,
        anomalyWindowMs: 25,
        onBackgroundSummariesFlushed: (_handle, entries) => {
          flushedBatches.push(entries.map((entry) => entry.id))
        }
      })
      const waited = await burst.waits(
        db,
        'orca_session_id:primary-1',
        'primary-1',
        [
          {
            type: 'status',
            priority: 'normal',
            thread_id: null,
            reply_to: null,
            from_handle: 'worker-1'
          }
        ],
        true
      )
      expect(waited).toBe(true)
      expect(burst.anomalyCoalescer.totalPendingCount()).toBe(1)
      await vi.waitFor(
        () => {
          expect(flushedBatches.length).toBe(1)
        },
        { timeout: 1_000 }
      )
      expect(burst.anomalyCoalescer.totalPendingCount()).toBe(0)
      expect(redriven).toContain('orca_session_id:primary-1')
      burst.dispose()
      expect(burst.anomalyCoalescer.totalPendingCount()).toBe(0)
    } finally {
      db.close()
    }
  })

  it('M-04 & m-01: /clear rotation preserves seedText excerpt into child first turn, records assistant tokens once per turn, and deliver derives isTurnRunning', async () => {
    const { dir, db } = makeTestDb()
    try {
      const guard = new ContextWaterlineGuard()
      const baseNow = 2_000_000_000
      for (let i = 0; i < 25; i += 1) {
        guard.recordHumanInput('root-home', `Owner instruction #${i}`, baseNow + i)
      }
      const memFs = {
        readText: async () => null,
        replaceText: async () => true,
        writeText: async () => true
      }
      const turnCtx = createBotTurnContext(
        memFs,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => '[Orca Control-Plane Situation Block — fallback]'
      )
      const scheduler = new PrimaryContextWaterlineScheduler({
        guard,
        getDb: () => db,
        isPrimarySession: (sid) => sid === 'root-home' || sid === 'child-home',
        resolveCanonicalSessionId: (sid) => sid,
        getFrozenPrefix: () => '[Frozen Primary Prefix]',
        onRotated: (seedText, childId) => {
          turnCtx.seedAfterClear?.(childId, seedText)
          turnCtx.compacted?.(childId)
        },
        getHost: () => ({
          deps: {
            store: {
              getRecord: () => ({ provider: 'claude', lease: { runtimeFence: 3 } })
            },
            agents: { capabilities: () => ({ compact: false }) }
          },
          conversationCommand: async () => ({ ok: true })
        })
      })

      const tokensBefore = guard.getMetrics('root-home')?.estimatedTokens ?? 0
      const readItems = async () => ({
        items: [
          {
            itemId: 'a1',
            revision: 1,
            sequence: 1,
            observedAt: baseNow,
            body: {
              kind: 'message' as const,
              role: 'assistant' as const,
              blocks: [{ type: 'text' as const, text: 'Detailed assistant analysis report.' }]
            }
          }
        ],
        openerIds: new Map<string, string>()
      })
      scheduler.recordTurnAssistantOutput('root-home', 'turn-42', readItems)
      scheduler.recordTurnAssistantOutput('root-home', 'turn-42', readItems)
      await vi.waitFor(() => {
        expect(guard.getMetrics('root-home')?.estimatedTokens ?? 0).toBeGreaterThan(tokensBefore)
      })
      const tokensAfterFirst = guard.getMetrics('root-home')!.estimatedTokens
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(guard.getMetrics('root-home')!.estimatedTokens).toBe(tokensAfterFirst)

      const rotated = await scheduler.evaluateSession(
        'root-home',
        baseNow + PRIMARY_IDLE_ROTATION_MS + 1_000
      )
      expect(rotated.rotated).toBe(true)
      turnCtx.launched(
        'root-home',
        'primary',
        dir,
        { soul: null, memory: null },
        true,
        { block: 'rules', name: 'Chief', delivered: true, recorded: 'rules', rebuilt: false },
        false
      )
      const firstPlan = await turnCtx.plan(
        'root-home',
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Continue?' }] },
        undefined,
        'turn-after-clear'
      )
      expect(firstPlan?.text).toContain('[Frozen Primary Prefix]')
      expect(firstPlan?.text).toContain('[Orca Control-Plane Situation Block')
      expect(firstPlan?.text).toContain('[Recent Owner Turns Excerpt]')
      expect(firstPlan?.text).toContain('Owner instruction #24')
      scheduler.dispose()

      const deliveries: (string | undefined)[] = []
      let steeringMode: 'inject' | 'queue' = 'inject'
      const fakeHost = {
        publishedWork: () => ({ activeTurn: { turnId: 'running-1' }, working: true }),
        deps: {
          store: {
            getConversation: () => ({ provider: 'claude' }),
            requireWritableRecord: () => ({ lease: { runtimeFence: 5 } })
          },
          agents: { capabilities: () => ({ steering: steeringMode }) }
        }
      }
      const fakeTurnHost = {
        send: async (_caller: unknown, params: { delivery?: string }) => {
          deliveries.push(params.delivery)
          return { ok: true as const, value: { kind: 'sent' as const } }
        },
        waitForSendSettlement: async () => ({ kind: 'accepted' as const })
      }
      await deliver(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotChatHost stub for live isTurnRunning test.
        fakeHost as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal StructuredAgentTurnHost stub.
        fakeTurnHost as never,
        'primary',
        'sess-m01',
        'Owner urgent check'
      )
      steeringMode = 'queue'
      await deliver(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotChatHost stub for live isTurnRunning test.
        fakeHost as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal StructuredAgentTurnHost stub.
        fakeTurnHost as never,
        'primary',
        'sess-m01',
        'Owner queued check'
      )
      expect(deliveries).toEqual([undefined, 'queue-if-active'])

      const order: string[] = []
      let releaseBlock!: () => void
      const blocker = new Promise<void>((resolve) => {
        releaseBlock = resolve
      })
      const pBg1 = enqueueBackgroundSessionSend('sess-coord-1', async () => {
        order.push('mail-1-start')
        await blocker
        order.push('mail-1-end')
      })
      const pBg2 = enqueueBackgroundSessionSend('sess-coord-1', async () => {
        order.push('mail-2')
      })
      const pOwner = primaryInboxPriorityScheduler.enqueue({
        sessionId: 'sess-coord-1',
        priority: 'owner',
        run: async () => {
          order.push('owner')
        }
      })
      releaseBlock()
      await Promise.all([pBg1, pBg2, pOwner])
      expect(order).toEqual(['mail-1-start', 'mail-1-end', 'owner', 'mail-2'])
    } finally {
      db.close()
    }
  })
})
