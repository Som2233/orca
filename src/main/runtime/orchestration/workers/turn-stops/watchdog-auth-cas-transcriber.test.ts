import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotItemsStore } from '../../../../bots/bot-items-store'
import {
  BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS,
  BOT_ITEM_WAITING_CHECK_BACK_FOLLOW_UP_MS
} from '../../../../bots/bot-item-waiting-check-back'
import {
  acquireFencedResourceLease,
  getWatchdogLease,
  prepareStagedWritableDir
} from '../../../../bots/execution-surface-provisioner'
import {
  transcribePitfallNote,
  transcribeWorkflowCandidate
} from '../../../../memory/event-note-transcriber'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  clearSessionCallerTokenRegistry,
  enforceMandateGateway,
  issueSessionCallerToken
} from '../../../rpc/dispatch/mandate-gateway-guard'
import { registerAskWatchdogLease } from '../../../rpc/methods/bots-asks'
import { stageReplyArtifacts } from '../../../rpc/methods/orchestration/messaging/reply-artifacts'
import { releaseLeaseAfterVerifiedReply } from '../../../rpc/methods/orchestration/messaging/reply-lease-release'
import {
  detectAuthOrRateLimitChallenge,
  freezeLeaseForAuthChallenge,
  observeBrowserResponseForHarness,
  resumeLeaseAfterAuthChallenge
} from './auth-challenge-guard'
import {
  CrossBotAskWatchdog,
  resolveEffectiveSlaMs,
  WATCHDOG_LEASE_TTL_MS
} from './cross-bot-ask-watchdog'
import {
  armRuntimeWatchdogLease,
  cancelRuntimeWatchdogLease,
  installHarnessRuntimeLifecycle,
  recordRuntimeRpcActivity
} from './harness-runtime-lifecycle'
import { runLiveReplyVerificationPipeline } from '../../coordinator/verification/reply-verification-lifecycle'

type Harness = { db: OrchestrationDb; dir: string; userData: string; memoryRoot: string }
const harnesses: Harness[] = []
const itemStores: BotItemsStore[] = []

afterEach(() => {
  clearSessionCallerTokenRegistry()
  for (const s of itemStores.splice(0)) {
    s.dispose()
  }
  for (const h of harnesses.splice(0)) {
    h.db.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'orca-p2a-watchdog-'))
  const userData = join(dir, 'user-data')
  const memoryRoot = join(dir, 'memory')
  mkdirSync(userData, { recursive: true })
  const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
  const h = { db, dir, userData, memoryRoot }
  harnesses.push(h)
  return h
}

describe('SRC-17 CrossBotAskWatchdog heartbeat, TDD diff guard, SLA override, and liveness', () => {
  it('refreshes heartbeat from host activity, resets counter on TDD code change, and interrupts 0-diff deadlock', async () => {
    const { db, memoryRoot } = createHarness()
    const t0 = 1_700_000_000_000
    let now = t0
    const interruptedTargets: string[] = []
    const watchdog = new CrossBotAskWatchdog(db, {
      now: () => now,
      interruptTurn: (target) => interruptedTargets.push(target),
      memoryRoot
    })

    registerAskWatchdogLease(db, {
      askId: 'ask-tdd-1',
      dispatchId: 'dsp-tdd-1',
      targetBot: 'bot-coder',
      targetChatId: 'chat-coder',
      orcaSessionId: 'sess-coder',
      boundProcessIncarnation: 'proc-c1',
      boundTurnId: 'turn-c1',
      primarySurfaceKind: 'git_worktree',
      slaTier: 'deep_work',
      manifestSlaOverrideMs: 90_000,
      now: t0
    })
    expect(getWatchdogLease(db, 'ask-tdd-1')?.slaDeadlineAt).toBe(t0 + 90_000)
    expect(
      resolveEffectiveSlaMs({
        slaTier: 'light',
        manifestSlaOverrideMs: 120_000,
        bundleSlaOverrideMs: 60_000
      })
    ).toBe(120_000)
    expect(resolveEffectiveSlaMs({ slaTier: 'light', bundleSlaOverrideMs: 60_000 })).toBe(60_000)

    // Host-derived heartbeat auto-refresh
    now = t0 + 30_000
    expect(watchdog.recordHostActivity({ orcaSessionId: 'sess-coder' }, 'tool_hook')).toBe(1)
    expect(getWatchdogLease(db, 'ask-tdd-1')?.heartbeatAt).toBe(now)
    expect(getWatchdogLease(db, 'ask-tdd-1')?.expiresAt).toBe(now + WATCHDOG_LEASE_TTL_MS)

    // TDD loop: 4 consecutive failures of same test command, but code diff changes every time -> never interrupts!
    for (let i = 1; i <= 4; i += 1) {
      const outcome = await watchdog.recordCommandFailure({
        askId: 'ask-tdd-1',
        commandKey: 'pnpm test foo.test.ts',
        workspaceDiffFingerprint: `sha256:diff-v${i}`,
        supportsTurnInterrupt: true,
        scopeKey: 'repo-demo',
        now: t0 + 40_000 + i * 1000
      })
      expect(outcome.interrupted).toBe(false)
      expect(outcome.consecutiveSameCmdFailures).toBe(1)
      if (i > 1) {
        expect(outcome.diffChangedReset).toBe(true)
      }
    }

    // 0-diff deadlock: same diff fingerprint 3 times -> interrupts & writes pitfall note
    const f1 = await watchdog.recordCommandFailure({
      askId: 'ask-tdd-1',
      commandKey: 'pnpm test foo.test.ts',
      workspaceDiffFingerprint: 'sha256:stuck',
      supportsTurnInterrupt: true,
      scopeKey: 'repo-demo',
      now: t0 + 50_000
    })
    expect(f1.interrupted).toBe(false)
    const f2 = await watchdog.recordCommandFailure({
      askId: 'ask-tdd-1',
      commandKey: 'pnpm test foo.test.ts',
      workspaceDiffFingerprint: 'sha256:stuck',
      supportsTurnInterrupt: true,
      scopeKey: 'repo-demo',
      now: t0 + 51_000
    })
    expect(f2.interrupted).toBe(false)
    const f3 = await watchdog.recordCommandFailure({
      askId: 'ask-tdd-1',
      commandKey: 'pnpm test foo.test.ts',
      workspaceDiffFingerprint: 'sha256:stuck',
      supportsTurnInterrupt: true,
      scopeKey: 'repo-demo',
      now: t0 + 52_000
    })
    expect(f3.interrupted).toBe(true)
    expect(f3.interruptStrategy).toBe('worker_turn_interrupt')
    expect(interruptedTargets).toEqual(['chat-coder'])
    expect(f3.lease.state).toBe('interrupted')
    expect(f3.lease.boundTurnId).toBeNull()
    watchdog.dispose()
  })

  it('freezes unverifiable leases on SLA deadline with lease_epoch+1 and never dual-spawns', async () => {
    const { db } = createHarness()
    const watchdog = new CrossBotAskWatchdog(db)
    acquireFencedResourceLease(db, {
      askId: 'ask-sla-1',
      dispatchId: 'dsp-sla-1',
      targetBot: 'bot-remote',
      targetChatId: 'chat-r',
      boundTurnId: 'turn-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:remote-1'],
      slaTier: 'light'
    })
    const beforeEpoch = getWatchdogLease(db, 'ask-sla-1')!.leaseEpoch
    const res = await watchdog.evaluateSlaDeadline({
      askId: 'ask-sla-1',
      probeLiveness: () => 'unverifiable'
    })
    expect(res.action).toBe('escalated_frozen')
    expect(res.allowRedispatch).toBe(false)
    expect(res.lease.state).toBe('escalated')
    expect(res.lease.boundTurnId).toBeNull()
    expect(res.lease.leaseEpoch).toBe(beforeEpoch + 1)
    watchdog.dispose()
  })
})

describe('SRC-18 external taint stamping and channel-neutral 2FA lock freeze', () => {
  it('freezes lease synchronously on 2FA/429 challenge, blocks same-turn retry, and resumes on new turn', async () => {
    const { db, memoryRoot } = createHarness()
    expect(detectAuthOrRateLimitChallenge({ statusCode: 429 }).detected).toBe(true)
    expect(detectAuthOrRateLimitChallenge({ text: 'Please enter your 2FA code' }).detected).toBe(
      true
    )

    acquireFencedResourceLease(db, {
      askId: 'ask-auth-1',
      dispatchId: 'dsp-auth-1',
      targetBot: 'bot-acct',
      targetChatId: 'chat-acct',
      orcaSessionId: 'sess-acct',
      boundProcessIncarnation: 'proc-a1',
      boundTurnId: 'turn-a1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:prod-cloud'],
      slaTier: 'routine_ops'
    })
    const { token } = issueSessionCallerToken({
      orcaSessionId: 'sess-acct',
      processIncarnation: 'proc-a1',
      botId: 'bot-acct',
      askId: 'ask-auth-1',
      dispatchId: 'dsp-auth-1'
    })

    // Built-in browser response with 403/CAPTCHA sets tainted_external=1 and freezes lease
    const obs = await observeBrowserResponseForHarness(db, 'sess-acct', {
      status: 403,
      url: 'https://portal.example.com/login',
      body: 'Verify you are human - CAPTCHA required'
    })
    expect(obs.tainted).toBe(true)
    expect(obs.frozen).not.toBeNull()
    expect(obs.frozen!.lease.state).toBe('paused_auth_challenge')
    expect(obs.frozen!.lease.boundTurnId).toBeNull()
    expect(obs.frozen!.lease.leaseEpoch).toBe(2)
    expect(obs.frozen!.lease.taintedExternal).toBe(true)

    // Desktop-only approval row in security_approval_requests (mirror_to_external_im = 0)
    const approvalRow = db.db
      .prepare(
        'SELECT mirror_to_external_im, status FROM security_approval_requests WHERE approval_id = ?'
      )
      .get(obs.frozen!.approvalId)
    expect(approvalRow).toMatchObject({ mirror_to_external_im: 0, status: 'pending' })

    // Second request in same turn is rejected at gateway entry with stale_fencing_token
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'browser.click',
        params: { ref: 'btn-1' },
        targetResourceKey: 'acct:prod-cloud',
        callerFencing: { callerToken: token, expectedLeaseEpoch: 1 }
      })
    ).toThrowError(expect.objectContaining({ code: 'stale_fencing_token' }))

    // Competing cron task cannot acquire the frozen surface_lock_key
    expect(() =>
      acquireFencedResourceLease(db, {
        askId: 'ask-cron-2',
        targetBot: 'bot-acct',
        targetChatId: 'chat-cron',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['acct:prod-cloud'],
        slaTier: 'light'
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))

    // Same-session resume on a new turn increments lease_epoch + 1 and rebinds activeTurnId
    const resumed = resumeLeaseAfterAuthChallenge(db, {
      askId: 'ask-auth-1',
      newTurnId: 'turn-a2'
    })
    expect(resumed.state).toBe('active')
    expect(resumed.boundTurnId).toBe('turn-a2')
    expect(resumed.leaseEpoch).toBe(3)

    // Also test direct external CLI auth-challenge freeze with pitfall transcription
    const frozenAgain = await freezeLeaseForAuthChallenge(db, {
      askId: 'ask-auth-1',
      reason: 'auth_challenge',
      channel: 'external_cli',
      scopeKey: 'acct-cloud',
      memoryRoot
    })
    expect(frozenAgain.lease.leaseEpoch).toBe(4)
  })
})

describe('SRC-19 deliverables-cas dual-anchoring, atomic lease release, 1h/24h check-back, and SRC-32 transcriber', () => {
  it('dual-anchors staged artifacts into deliverables-cas surviving ephemeral cleanup and releases lease atomically', async () => {
    const { db, dir, userData } = createHarness()
    const srcArtifact = join(dir, 'weekly-report.md')
    writeFileSync(srcArtifact, '# Weekly Ops Report\nAll checks green.\n', 'utf8')

    const staged = await stageReplyArtifacts({
      artifacts: [{ path: srcArtifact }],
      recipientSessionId: 'ephemeral-session-1',
      stateDirectory: userData,
      sourceBotName: 'ops-bot'
    })
    expect(staged).toHaveLength(1)
    expect(staged[0]!.sha256).toMatch(/^[a-f0-9]{64}$/)
    const casFile = join(userData, 'deliverables-cas', staged[0]!.sha256!, staged[0]!.name)
    expect(existsSync(casFile)).toBe(true)

    // Delete ephemeral chat scratch directory; CAS deliverable survives intact
    rmSync(join(userData, 'native-chat-scratch'), { recursive: true, force: true })
    expect(existsSync(casFile)).toBe(true)
    expect(readFileSync(casFile, 'utf8')).toContain('Weekly Ops Report')

    // Atomic lease release cancels SLA timer, commits .orca-staging, increments epoch, frees surface_lock_key
    const writableRoot = join(dir, 'reports')
    const { stagingDir } = await prepareStagedWritableDir({
      writablePath: writableRoot,
      dispatchId: 'dsp-rel-1',
      homeDir: join(dir, 'home'),
      userDataPath: userData
    })
    writeFileSync(join(stagingDir, 'summary.md'), 'final summary', 'utf8')

    const watchdog = new CrossBotAskWatchdog(db)
    acquireFencedResourceLease(db, {
      askId: 'ask-rel-1',
      dispatchId: 'dsp-rel-1',
      targetBot: 'bot-ops',
      targetChatId: 'chat-ops',
      primarySurfaceKind: 'exclusive_resource',
      mountedResources: { writablePaths: [writableRoot] },
      exclusiveResources: ['acct:release-1'],
      slaTier: 'light'
    })
    watchdog.scheduleSlaTimer('ask-rel-1', Date.now() + 60_000, () => {})

    const released = await releaseLeaseAfterVerifiedReply({
      db,
      askId: 'ask-rel-1',
      watchdog,
      pathOptions: { homeDir: join(dir, 'home'), userDataPath: userData }
    })
    expect(released.released).toBe(true)
    expect(released.timerCancelled).toBe(true)
    expect(released.committedFiles).toEqual(['summary.md'])
    expect(existsSync(join(writableRoot, 'summary.md'))).toBe(true)
    expect(released.lease?.state).toBe('resolved')
    expect(released.lease?.leaseEpoch).toBe(2)

    // Lock key is now free for a subsequent dispatch
    const nextLease = acquireFencedResourceLease(db, {
      askId: 'ask-rel-2',
      targetBot: 'bot-ops',
      targetChatId: 'chat-ops-2',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:release-1'],
      slaTier: 'light'
    })
    expect(nextLease.leaseEpoch).toBe(3)
    watchdog.dispose()
  })

  it('aligns waiting check-back to 1h and 24h stages', () => {
    const store = BotItemsStore.open(':memory:')
    itemStores.push(store)
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const actor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'home' }
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'home',
        source: { kind: 'home', title: null },
        title: 'Await approval',
        status: 'working',
        links: []
      },
      actor,
      t0
    )
    store.set(uid, { status: 'waiting', note: 'vendor confirmation' }, actor, t0)

    expect(store.nextWaitingCheckBackAt(['bot-1'], [])).toBe(
      t0 + BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS
    )
    expect(
      store.waitingCheckBacks(t0 + BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS - 1, ['bot-1'], [])
    ).toHaveLength(0)

    const at1h = store.waitingCheckBacks(t0 + BOT_ITEM_WAITING_CHECK_BACK_FIRST_MS, ['bot-1'], [])
    expect(at1h).toHaveLength(1)
    expect(store.nextWaitingCheckBackAt(['bot-1'], [])).toBe(
      t0 + BOT_ITEM_WAITING_CHECK_BACK_FOLLOW_UP_MS
    )

    const at24h = store.waitingCheckBacks(
      t0 + BOT_ITEM_WAITING_CHECK_BACK_FOLLOW_UP_MS,
      ['bot-1'],
      []
    )
    expect(at24h).toHaveLength(1)
    expect(store.nextWaitingCheckBackAt(['bot-1'], [])).toBeNull()
  })

  it('transcribes pitfall and workflow-candidate notes inheriting tainted_external, source anchors, and secret redaction', async () => {
    const { db, memoryRoot } = createHarness()
    acquireFencedResourceLease(db, {
      askId: 'ask-mem-1',
      dispatchId: 'dsp-mem-1',
      targetBot: 'bot-ops',
      targetChatId: 'chat-m',
      orcaSessionId: 'sess-tainted',
      primarySurfaceKind: 'chat_only',
      taintedExternal: true,
      slaTier: 'light'
    })

    const pitfall = await transcribePitfallNote({
      scope: 'proj-ops',
      reason: 'verifier_rejected',
      summary: `Missing receipt ${['pass', 'word: ', 'super-secret-123'].join('')}`,
      evidenceLines: ['Screenshot was empty'],
      callerSessionId: 'sess-tainted',
      dispatchId: 'dsp-mem-1',
      askId: 'ask-mem-1',
      db,
      memoryRoot
    })
    expect(pitfall.trust).toBe('external')
    expect(pitfall.taintedOverride).toBe(true)
    expect(pitfall.source).toEqual(expect.arrayContaining(['dispatch:dsp-mem-1', 'ask:ask-mem-1']))
    const pitfallText = readFileSync(pitfall.notePath, 'utf8')
    expect(pitfallText).not.toContain('super-secret-123')
    expect(pitfallText).toContain('trust: external')

    const wf = await transcribeWorkflowCandidate({
      title: 'Weekly quota audit',
      trigger: 'When auditing cloud quotas',
      steps: ['Query quota CLI', 'Generate markdown report', 'Run verification probe'],
      verificationCommand: 'node check.mjs',
      askId: 'ask-clean',
      db,
      memoryRoot
    })
    expect(wf.scope).toBe('shared')
    expect(wf.trust).toBe('internal')
    expect(readFileSync(wf.notePath, 'utf8')).toContain('kind: workflow-candidate')
  })

  it('wires live runtime watchdog lifecycle and live reply verification pipeline end-to-end', async () => {
    const { db, userData, memoryRoot } = createHarness()
    const t0 = 1_700_000_000_000
    let now = t0
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      now: () => now,
      mountToolRelay: false,
      userDataPath: userData,
      memoryRoot
    })
    try {
      const lease = registerAskWatchdogLease(db, {
        askId: 'ask-live-1',
        dispatchId: 'dsp-live-1',
        targetBot: 'bot-live',
        targetChatId: 'chat-live',
        orcaSessionId: 'sess-live-1',
        primarySurfaceKind: 'chat_only',
        slaTier: 'light',
        now: t0
      })
      expect(armRuntimeWatchdogLease(db, lease)).toBe(true)
      now = t0 + 15_000
      expect(recordRuntimeRpcActivity(db, { orcaSessionId: 'sess-live-1' })).toBe(1)
      expect(getWatchdogLease(db, 'ask-live-1')?.heartbeatAt).toBe(now)

      await expect(
        runLiveReplyVerificationPipeline({
          db,
          askId: 'ask-live-1',
          replyBody: `Leaked ${['api', '_key: ', 'synthetic-live-secret-1'].join('')}`,
          userDataPath: userData,
          memoryRoot
        })
      ).rejects.toMatchObject({ code: 'step1_probe_failed' })

      const clean = await runLiveReplyVerificationPipeline({
        db,
        askId: 'ask-live-1',
        replyBody: 'Clean verified reply output.',
        userDataPath: userData,
        memoryRoot
      })
      expect(clean.verificationRan).toBe(true)
      expect(clean.body).toBe('Clean verified reply output.')
      expect(cancelRuntimeWatchdogLease(db, 'ask-live-1')).toBe(true)
    } finally {
      lifecycle.dispose()
    }
  })
})
