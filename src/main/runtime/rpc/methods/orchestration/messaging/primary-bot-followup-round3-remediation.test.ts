import { existsSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  prepareCrossBotDispatchSurface,
  releaseCrossBotDispatchLeaseOnSettlement
} from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  acquireFencedResourceLease,
  escalateUnverifiableSla,
  getWatchdogLease,
  pauseForAuthChallenge,
  SLA_TIER_DEADLINE_MS
} from '../../../../../bots/execution-surface-provisioner'
import { baselineMetaFilePath } from '../../../../../bots/execution-surface-staging-baseline'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { freezeLeaseForAuthChallenge } from '../../../../orchestration/workers/turn-stops/auth-challenge-guard'
import { buildLiveHarnessMcpCallbacks } from '../../../../orchestration/workers/turn-stops/harness-mcp-live-callbacks'
import {
  armRuntimeWatchdogLease,
  cancelRuntimeWatchdogLease,
  installHarnessRuntimeLifecycle,
  resumeRuntimeAuthChallengeLease
} from '../../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcRequest } from '../../../core'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken
} from '../../../dispatch/caller-session-token-registry'
import { RpcDispatcher } from '../../../dispatcher'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { registerAskWatchdogLease } from '../../bots-asks'
import { executeOrchestrationHandBack } from './handback-method'
import { ORCHESTRATION_REPLY_METHOD } from './reply-method'
import {
  createAdversarialTempEnv,
  seedWorkerBundle
} from './primary-bot-followup-adversarial.test-fixture'

const waitRealMacrotaskTick = (): Promise<void> =>
  new Promise<void>((resolve) => {
    // ast-grep-ignore: test-no-real-time-wait -- B-R3-01/B-R3-02 intentionally let real macrotask ticks advance so any 0ms SLA timer would fire
    setTimeout(resolve, 35)
  })

describe('Round 3 blind-audit remediation: 2FA SLA refresh, queued freeze guard, and staging cleanup (B-R3-01, B-R3-02, M-R3-01)', () => {
  const dbs: OrchestrationDb[] = []
  const tempDirs: string[] = []
  const disposers: (() => void)[] = []

  const openDb = (): OrchestrationDb => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    return db
  }

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      dispose()
    }
    clearSessionCallerTokenRegistry()
    setStructuredAgentSessionHost(null)
    for (const db of dbs.splice(0)) {
      db.close()
    }
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('B-R3-01: refreshes sla_deadline_at & expires_at on 2FA resume past original SLA and stays active after a real macrotask tick', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-br301-')
    const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: env.userDataPath,
      memoryRoot: join(env.root, 'memory'),
      pathOptions
    })
    disposers.push(lifecycle.dispose)

    // 1) Default light tier: t=1000 (orig SLA 301_000), freeze at t=2000, resume at t=1_002_000.
    const lease = acquireFencedResourceLease(db, {
      askId: 'ask_r301_light',
      targetBot: 'worker-plain',
      targetChatId: 'orca_session_id:sess-r301-1',
      orcaSessionId: 'sess-r301-1',
      boundTurnId: 'turn-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r301-1'],
      slaTier: 'light',
      now: 1000
    })
    expect(lease.slaDeadlineAt).toBe(1000 + SLA_TIER_DEADLINE_MS.light)
    armRuntimeWatchdogLease(db, lease, 1000)

    await freezeLeaseForAuthChallenge(db, {
      askId: 'ask_r301_light',
      reason: 'auth_challenge:2fa',
      channel: 'builtin_browser',
      memoryRoot: join(env.root, 'memory'),
      now: 2000
    })
    expect(getWatchdogLease(db, 'ask_r301_light')?.state).toBe('paused_auth_challenge')

    const resumed = resumeRuntimeAuthChallengeLease(db, {
      askId: 'ask_r301_light',
      newTurnId: 'turn-2',
      now: 1_002_000
    })
    expect(resumed.state).toBe('active')
    expect(resumed.slaDeadlineAt).toBe(1_002_000 + SLA_TIER_DEADLINE_MS.light)
    expect(resumed.slaDeadlineAt).toBeGreaterThan(1_002_000)
    expect(resumed.expiresAt).toBeGreaterThan(1_002_000)

    // Wait a real macrotask tick WITHOUT cancelling the timer first -> state must remain active.
    await waitRealMacrotaskTick()
    expect(getWatchdogLease(db, 'ask_r301_light')).toMatchObject({
      state: 'active',
      boundTurnId: 'turn-2',
      slaDeadlineAt: 1_002_000 + SLA_TIER_DEADLINE_MS.light
    })
    expect(cancelRuntimeWatchdogLease(db, 'ask_r301_light')).toBe(true)

    // 2) Respects bundle slaOverrideMs and manifest slaOverrideMs on resume.
    await seedWorkerBundle(db, {
      botId: 'worker-bundle-sla',
      ...pathOptions,
      slaTier: 'light',
      slaOverrideMs: 420_000
    })
    acquireFencedResourceLease(db, {
      askId: 'ask_r301_bundle',
      targetBot: 'worker-bundle-sla',
      targetChatId: 'orca_session_id:sess-r301-bundle',
      orcaSessionId: 'sess-r301-bundle',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1000
    })
    pauseForAuthChallenge(db, 'ask_r301_bundle', 2000)
    const resumedBundle = resumeRuntimeAuthChallengeLease(db, {
      askId: 'ask_r301_bundle',
      newTurnId: 'turn-bundle-2',
      now: 1_002_000
    })
    expect(resumedBundle.slaDeadlineAt).toBe(1_002_000 + 420_000)
    await waitRealMacrotaskTick()
    expect(getWatchdogLease(db, 'ask_r301_bundle')?.state).toBe('active')

    registerAskWatchdogLease(db, {
      askId: 'ask_r301_manifest',
      targetBot: 'worker-bundle-sla',
      targetChatId: 'orca_session_id:sess-r301-manifest',
      orcaSessionId: 'sess-r301-manifest',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      manifestSlaOverrideMs: 77_000,
      bundleSlaOverrideMs: 420_000,
      now: 1000
    })
    pauseForAuthChallenge(db, 'ask_r301_manifest', 2000)
    const resumedManifest = resumeRuntimeAuthChallengeLease(db, {
      askId: 'ask_r301_manifest',
      newTurnId: 'turn-manifest-2',
      now: 1_002_000
    })
    expect(resumedManifest.slaDeadlineAt).toBe(1_002_000 + 77_000)
    await waitRealMacrotaskTick()
    expect(getWatchdogLease(db, 'ask_r301_manifest')?.state).toBe('active')
  })

  it('B-R3-02: cancels & guards queued same-session leases during 2FA/escalated freeze, refreshes & re-arms on resume, and hands over lock on reply cleanly', async () => {
    const rpcHarness = createOrchestrationRpcHarness()
    disposers.push(() => rpcHarness.cleanup())
    const env = await createAdversarialTempEnv(tempDirs, 'orca-br302-')
    const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
    const { db, runtime } = rpcHarness.setup()
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: env.userDataPath,
      memoryRoot: join(env.root, 'memory'),
      pathOptions
    })
    disposers.push(lifecycle.dispose)

    const coordSession = '11111111-1111-4111-8111-111111111111'
    const workerSession = '22222222-2222-4222-8222-222222222222'
    const run = db.createRun({
      objective: 'Queued 2FA flow',
      coordinatorHandle: `orca_session_id:${coordSession}`,
      coordinatorPaneKey: null
    })
    const m1 = db.insertMessage({
      id: 'msg_r302_1',
      from: `orca_session_id:${coordSession}`,
      to: `orca_session_id:${workerSession}`,
      subject: 'Primary ask',
      body: 'Do login task',
      runId: run.id
    })
    const m2 = db.insertMessage({
      id: 'msg_r302_2',
      from: `orca_session_id:${coordSession}`,
      to: `orca_session_id:${workerSession}`,
      subject: 'Queued follow-up',
      body: 'Follow-up after login',
      runId: run.id
    })

    const lease1 = acquireFencedResourceLease(db, {
      askId: m1.id,
      targetBot: 'worker-ops',
      targetChatId: `orca_session_id:${workerSession}`,
      orcaSessionId: workerSession,
      boundProcessIncarnation: 'inc-r302',
      boundTurnId: 'turn-r302-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-lock'],
      slaTier: 'light',
      now: 1000
    })
    const lease2 = acquireFencedResourceLease(db, {
      askId: m2.id,
      targetBot: 'worker-ops',
      targetChatId: `orca_session_id:${workerSession}`,
      orcaSessionId: workerSession,
      boundProcessIncarnation: 'inc-r302',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-lock'],
      slaTier: 'light',
      now: 1100
    })
    expect(lease1.surfaceLockKey).toBe('resource:r302-lock')
    expect(lease2.surfaceLockKey).toBeNull()
    armRuntimeWatchdogLease(db, lease1, 1000)
    armRuntimeWatchdogLease(db, lease2, 1100)

    // Freeze msg_1 for 2FA -> BOTH msg_1 AND queued msg_2 SLA timers are cancelled synchronously.
    await freezeLeaseForAuthChallenge(db, {
      askId: m1.id,
      reason: 'auth_challenge:2fa',
      channel: 'external_cli',
      memoryRoot: join(env.root, 'memory'),
      now: 2000
    })
    expect(lifecycle.watchdog.cancelSlaTimer(m1.id)).toBe(false)
    expect(lifecycle.watchdog.cancelSlaTimer(m2.id)).toBe(false)

    // Across original SLA window, manual evaluateSlaDeadline & 3x recordCommandFailure on msg_2 are ignored.
    const evalExited = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: m2.id,
      probeLiveness: () => 'exited',
      now: 500_000
    })
    expect(evalExited.action).toBe('ignored_inactive_lease')
    expect(evalExited.allowRedispatch).toBe(false)
    const evalLive = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: m2.id,
      probeLiveness: () => 'live',
      now: 500_100
    })
    expect(evalLive.action).toBe('ignored_inactive_lease')
    for (let i = 0; i < 3; i += 1) {
      const failRes = await lifecycle.watchdog.recordCommandFailure({
        askId: m2.id,
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'sha256:same',
        now: 500_200 + i * 10
      })
      expect(failRes.interrupted).toBe(false)
      expect(failRes.interruptStrategy).toBe('none')
    }
    expect(getWatchdogLease(db, m2.id)?.state).toBe('active')

    // Resume msg_1 at t=1_002_000 -> BOTH msg_1 & msg_2 refresh deadlines & re-arm timers; wait real tick.
    const resumed1 = resumeRuntimeAuthChallengeLease(db, {
      askId: m1.id,
      newTurnId: 'turn-r302-resumed',
      now: 1_002_000
    })
    await waitRealMacrotaskTick()
    const afterTick1 = getWatchdogLease(db, m1.id)!
    const afterTick2 = getWatchdogLease(db, m2.id)!
    expect(afterTick1.state).toBe('active')
    expect(afterTick2.state).toBe('active')
    expect(afterTick1.slaDeadlineAt).toBeGreaterThan(1_002_000)
    expect(afterTick1.expiresAt).toBeGreaterThan(1_002_000)
    expect(afterTick2.slaDeadlineAt).toBeGreaterThan(1_002_000)
    expect(afterTick2.expiresAt).toBeGreaterThan(1_002_000)

    // Same-session orchestration.reply --id msg_1 succeeds through real RpcDispatcher (zero stale_fencing_token)
    // and atomically hands over surface_lock_key to queued msg_2 with strictly higher lease_epoch.
    const issued = issueSessionCallerToken({
      orcaSessionId: workerSession,
      processIncarnation: 'inc-r302',
      botId: 'worker-ops'
    })
    const sessionViews = new Map(
      [coordSession, workerSession].map((id) => [id, botChat('Chat', id).record])
    )
    const writableRecords = new Map(
      [coordSession, workerSession].map((id) => [
        id,
        agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: id }))
      ])
    )
    const replyHost = {
      hasSession: (id: string) => sessionViews.has(id),
      publishedWork: (id: string) =>
        id === workerSession
          ? { activeTurn: { turnId: 'turn-r302-resumed' } }
          : { activeTurn: null },
      readStatusSummary: () => ({ status: 'running' }),
      deps: {
        store: {
          getConversation: (id: string) => sessionViews.get(id) ?? null,
          listConversations: () => [...sessionViews.values()],
          getRecord: (id: string) => writableRecords.get(id) ?? null,
          listRecords: () => [...writableRecords.values()],
          requireWritableRecord: (id: string) => writableRecords.get(id)!
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fencing and recipient checks read only these methods.
    setStructuredAgentSessionHost(replyHost as unknown as StructuredAgentSessionHost)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)

    const replyBody = [
      'Completed msg_1 after 2FA',
      '```json',
      JSON.stringify({ resourceKey: 'resource:r302-lock', action: 'completed', status: 'ok' }),
      '```'
    ].join('\n')

    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [ORCHESTRATION_REPLY_METHOD]
    })
    const replyReq: RpcRequest = {
      id: 'req-reply-m1',
      authToken: 'test-auth-token',
      method: 'orchestration.reply',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: { agentSessionId: workerSession },
      params: {
        id: m1.id,
        body: replyBody
      },
      sessionCallerToken: issued.token
    }
    const replyRes = await dispatcher.dispatch(replyReq, { caller: LOCAL_CLI_RPC_CALLER })
    if (!replyRes.ok) {
      throw new Error(`Expected orchestration.reply to succeed: ${JSON.stringify(replyRes.error)}`)
    }
    expect(replyRes.ok).toBe(true)

    const resolved1 = getWatchdogLease(db, m1.id)!
    const promoted2 = getWatchdogLease(db, m2.id)!
    expect(resolved1.state).toBe('resolved')
    expect(promoted2.state).toBe('active')
    expect(promoted2.surfaceLockKey).toBe('resource:r302-lock')
    expect(promoted2.leaseEpoch).toBeGreaterThan(resumed1.leaseEpoch)
    expect(promoted2.leaseEpoch).toBeGreaterThan(resolved1.leaseEpoch)

    // Same-session orchestration.reply --id msg_2 also succeeds cleanly and frees surface_lock_key.
    const reply2Res = await dispatcher.dispatch(
      {
        id: 'req-reply-m2',
        authToken: 'test-auth-token',
        method: 'orchestration.reply',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationCompatibilityEvidence: { agentSessionId: workerSession },
        params: {
          id: m2.id,
          body: replyBody
        },
        sessionCallerToken: issued.token
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    if (!reply2Res.ok) {
      throw new Error(
        `Expected orchestration.reply for msg_2 to succeed: ${JSON.stringify(reply2Res.error)}`
      )
    }
    expect(getWatchdogLease(db, m2.id)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(m2.id)).toBe(false)

    // Verify CLI handback, MCP handback (--reason auth_challenge), and escalated freeze cancel queued timers.
    const mCli1 = db.insertMessage({
      from: `orca_session_id:${coordSession}`,
      to: 'orca_session_id:sess-r302-cli',
      subject: 'CLI 2FA 1',
      body: 'Login',
      runId: run.id
    })
    const lCli1 = acquireFencedResourceLease(db, {
      askId: mCli1.id,
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-r302-cli',
      orcaSessionId: 'sess-r302-cli',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-cli'],
      slaTier: 'light',
      now: 1000
    })
    const lCli2 = acquireFencedResourceLease(db, {
      askId: 'ask_r302_cli_q',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-r302-cli',
      orcaSessionId: 'sess-r302-cli',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-cli'],
      slaTier: 'light',
      now: 1100
    })
    armRuntimeWatchdogLease(db, lCli1, 1000)
    armRuntimeWatchdogLease(db, lCli2, 1100)
    await executeOrchestrationHandBack(
      { getOrchestrationDb: () => db, notifyMessageArrived: () => {} },
      { id: mCli1.id, reason: 'auth_challenge', note: '2FA needed' }
    )
    expect(lifecycle.watchdog.cancelSlaTimer('ask_r302_cli_q')).toBe(false)

    const mMcp1 = db.insertMessage({
      from: `orca_session_id:${coordSession}`,
      to: 'orca_session_id:sess-r302-mcp',
      subject: 'MCP 2FA 1',
      body: 'OTP',
      runId: run.id
    })
    const lMcp1 = acquireFencedResourceLease(db, {
      askId: mMcp1.id,
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-r302-mcp',
      orcaSessionId: 'sess-r302-mcp',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-mcp'],
      slaTier: 'light',
      now: 1000
    })
    const lMcp2 = acquireFencedResourceLease(db, {
      askId: 'ask_r302_mcp_q',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-r302-mcp',
      orcaSessionId: 'sess-r302-mcp',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-mcp'],
      slaTier: 'light',
      now: 1100
    })
    armRuntimeWatchdogLease(db, lMcp1, 1000)
    armRuntimeWatchdogLease(db, lMcp2, 1100)
    const mcpCallbacks = buildLiveHarnessMcpCallbacks({
      db,
      watchdog: lifecycle.watchdog,
      userDataPath: env.userDataPath,
      memoryRoot: join(env.root, 'memory')
    })
    await mcpCallbacks.onOrchestrationHandback!(
      { id: mMcp1.id, reason: 'auth_challenge', note: 'OTP required' },
      {
        botId: 'worker-ops',
        orcaSessionId: 'sess-r302-mcp',
        askId: mMcp1.id,
        dispatchId: null,
        callerToken: 'test-mcp-token'
      }
    )
    expect(lifecycle.watchdog.cancelSlaTimer('ask_r302_mcp_q')).toBe(false)

    const lEsc1 = acquireFencedResourceLease(db, {
      askId: 'ask_r302_esc_1',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-r302-esc',
      orcaSessionId: 'sess-r302-esc',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-esc'],
      slaTier: 'light',
      now: 1000
    })
    const lEsc2 = acquireFencedResourceLease(db, {
      askId: 'ask_r302_esc_2',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-r302-esc',
      orcaSessionId: 'sess-r302-esc',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:r302-esc'],
      slaTier: 'light',
      now: 1100
    })
    armRuntimeWatchdogLease(db, lEsc1, 1000)
    armRuntimeWatchdogLease(db, lEsc2, 1100)
    const escRes = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: 'ask_r302_esc_1',
      probeLiveness: () => 'unverifiable',
      now: 2000
    })
    expect(escRes.action).toBe('escalated_frozen')
    expect(lifecycle.watchdog.cancelSlaTimer('ask_r302_esc_2')).toBe(false)
    const escQueuedEval = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: 'ask_r302_esc_2',
      probeLiveness: () => 'exited',
      now: 900_000
    })
    expect(escQueuedEval.action).toBe('ignored_inactive_lease')
    expect(getWatchdogLease(db, 'ask_r302_esc_2')?.state).toBe('active')
  })

  it('M-R3-01: cleans primary & cascaded .orca-staging/<askId> + baseline on expired/interrupted and idempotently on settlement while preserving paused/escalated staging', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-mr301-')
    const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
    await seedWorkerBundle(db, {
      botId: 'worker-ops',
      ...pathOptions,
      writablePaths: [env.writableRoot],
      exclusiveResources: ['resource:mr301-lock']
    })
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: env.userDataPath,
      pathOptions
    })
    disposers.push(lifecycle.dispose)

    // 1) Primary expired + queued cascaded -> BOTH primary and queued staging dirs & baselines deleted.
    const exp1Surf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_exp_1',
      targetBotId: 'worker-ops',
      body: 'Primary expired work',
      pathOptions
    })
    exp1Surf.acquireLease('orca_session_id:sess-mr301-exp')
    const exp2Surf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_exp_2',
      targetBotId: 'worker-ops',
      body: 'Queued expired work',
      pathOptions
    })
    exp2Surf.acquireLease('orca_session_id:sess-mr301-exp')

    const exp1Staging = join(env.writableRoot, '.orca-staging', 'ask_mr301_exp_1')
    const exp1Meta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_exp_1')
    const exp2Staging = join(env.writableRoot, '.orca-staging', 'ask_mr301_exp_2')
    const exp2Meta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_exp_2')
    expect(existsSync(exp1Staging)).toBe(true)
    expect(existsSync(exp1Meta)).toBe(true)
    expect(existsSync(exp2Staging)).toBe(true)
    expect(existsSync(exp2Meta)).toBe(true)

    const expOutcome = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: 'ask_mr301_exp_1',
      probeLiveness: () => 'exited',
      now: 5000
    })
    expect(expOutcome.action).toBe('expired_safe_redispatch')
    expect(existsSync(exp1Staging)).toBe(false)
    expect(existsSync(exp1Meta)).toBe(false)
    expect(existsSync(exp2Staging)).toBe(false)
    expect(existsSync(exp2Meta)).toBe(false)

    // 2) Primary interrupted + queued cascaded -> BOTH primary and queued staging dirs & baselines deleted.
    const int1Surf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_int_1',
      targetBotId: 'worker-ops',
      body: 'Primary interrupted work',
      pathOptions
    })
    int1Surf.acquireLease('orca_session_id:sess-mr301-int')
    const int2Surf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_int_2',
      targetBotId: 'worker-ops',
      body: 'Queued interrupted work',
      pathOptions
    })
    int2Surf.acquireLease('orca_session_id:sess-mr301-int')

    const int1Staging = join(env.writableRoot, '.orca-staging', 'ask_mr301_int_1')
    const int1Meta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_int_1')
    const int2Staging = join(env.writableRoot, '.orca-staging', 'ask_mr301_int_2')
    const int2Meta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_int_2')
    expect(existsSync(int1Staging)).toBe(true)
    expect(existsSync(int1Meta)).toBe(true)
    expect(existsSync(int2Staging)).toBe(true)

    for (let i = 0; i < 3; i += 1) {
      await lifecycle.watchdog.recordCommandFailure({
        askId: 'ask_mr301_int_1',
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'sha256:stuck',
        supportsTurnInterrupt: true,
        now: 6000 + i * 100
      })
    }
    expect(getWatchdogLease(db, 'ask_mr301_int_1')?.state).toBe('interrupted')
    expect(existsSync(int1Staging)).toBe(false)
    expect(existsSync(int1Meta)).toBe(false)
    expect(existsSync(int2Staging)).toBe(false)
    expect(existsSync(int2Meta)).toBe(false)

    // 3) Idempotent settlement fallback cleans leftover staging for expired/interrupted leases.
    const fallbackExpSurf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_fb_exp',
      targetBotId: 'worker-ops',
      body: 'Residual expired staging',
      pathOptions
    })
    fallbackExpSurf.acquireLease('orca_session_id:sess-mr301-fb-exp')
    db.db
      .prepare(`UPDATE cross_bot_watchdog_leases SET state = 'expired' WHERE ask_id = ?`)
      .run('ask_mr301_fb_exp')
    const fbExpStaging = join(env.writableRoot, '.orca-staging', 'ask_mr301_fb_exp')
    const fbExpMeta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_fb_exp')
    expect(existsSync(fbExpStaging)).toBe(true)
    const fbExpRes = await releaseCrossBotDispatchLeaseOnSettlement(db, 'ask_mr301_fb_exp', {
      pathOptions
    })
    expect(fbExpRes.released).toBe(false)
    expect(existsSync(fbExpStaging)).toBe(false)
    expect(existsSync(fbExpMeta)).toBe(false)

    const fallbackIntSurf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_fb_int',
      targetBotId: 'worker-ops',
      body: 'Residual interrupted staging',
      pathOptions
    })
    fallbackIntSurf.acquireLease('orca_session_id:sess-mr301-fb-int')
    db.db
      .prepare(`UPDATE cross_bot_watchdog_leases SET state = 'interrupted' WHERE ask_id = ?`)
      .run('ask_mr301_fb_int')
    const fbIntStaging = join(env.writableRoot, '.orca-staging', 'ask_mr301_fb_int')
    const fbIntMeta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_fb_int')
    expect(existsSync(fbIntStaging)).toBe(true)
    const fbIntRes = await releaseCrossBotDispatchLeaseOnSettlement(db, 'ask_mr301_fb_int', {
      pathOptions
    })
    expect(fbIntRes.released).toBe(false)
    expect(existsSync(fbIntStaging)).toBe(false)
    expect(existsSync(fbIntMeta)).toBe(false)

    // 4) paused_auth_challenge & escalated staging dirs MUST remain intact on releaseCrossBotDispatchLeaseOnSettlement.
    const pausedSurf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_paused',
      targetBotId: 'worker-ops',
      body: 'Paused work',
      pathOptions
    })
    pausedSurf.acquireLease('orca_session_id:sess-mr301-paused')
    pauseForAuthChallenge(db, 'ask_mr301_paused', 7000)
    const pausedStaging = join(env.writableRoot, '.orca-staging', 'ask_mr301_paused')
    const pausedMeta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_paused')
    const pausedRel = await releaseCrossBotDispatchLeaseOnSettlement(db, 'ask_mr301_paused', {
      pathOptions
    })
    expect(pausedRel.released).toBe(false)
    expect(existsSync(pausedStaging)).toBe(true)
    expect(existsSync(pausedMeta)).toBe(true)

    db.db
      .prepare(`UPDATE cross_bot_watchdog_leases SET state = 'resolved' WHERE ask_id = ?`)
      .run('ask_mr301_paused')
    const escSurf = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_mr301_esc',
      targetBotId: 'worker-ops',
      body: 'Escalated work',
      pathOptions
    })
    escSurf.acquireLease('orca_session_id:sess-mr301-esc')
    escalateUnverifiableSla(db, 'ask_mr301_esc', 8000)
    const escStaging = join(env.writableRoot, '.orca-staging', 'ask_mr301_esc')
    const escMeta = baselineMetaFilePath(env.writableRoot, 'ask_mr301_esc')
    const escRel = await releaseCrossBotDispatchLeaseOnSettlement(db, 'ask_mr301_esc', {
      pathOptions
    })
    expect(escRel.released).toBe(false)
    expect(existsSync(escStaging)).toBe(true)
    expect(existsSync(escMeta)).toBe(true)
  })
})
