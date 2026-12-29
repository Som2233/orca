import { existsSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareCrossBotDispatchSurface } from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  acquireFencedResourceLease,
  escalateUnverifiableSla,
  getWatchdogLease,
  resolveLease
} from '../../../../../bots/execution-surface-provisioner'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { CrossBotAskWatchdog } from '../../../../orchestration/workers/turn-stops/cross-bot-ask-watchdog'
import { installHarnessRuntimeLifecycle } from '../../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken
} from '../../../dispatch/caller-session-token-registry'
import { enforceMandateGateway } from '../../../dispatch/mandate-gateway-guard'
import { enforceRpcDispatcherMandateGateway } from '../../../dispatch/rpc-dispatcher-mandate-guard'
import {
  createAdversarialTempEnv,
  seedObserveProgram,
  seedTaskWithMandate,
  seedWorkerBundle
} from './primary-bot-followup-adversarial.test-fixture'

describe('Round 2 watchdog cascading, interrupted fencing, and post-resolve mandate provenance (B-R2-01..03)', () => {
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
    for (const db of dbs.splice(0)) {
      db.close()
    }
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('B-R2-01: cascades queued same-session leases on SLA expired without lock transfer, and freezes escalated locks', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-br201-')
    const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
    await seedWorkerBundle(db, {
      botId: 'worker-ops',
      ...pathOptions,
      writablePaths: [env.writableRoot],
      exclusiveResources: ['resource:lock-deadlock']
    })
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: env.userDataPath,
      pathOptions
    })
    disposers.push(lifecycle.dispose)

    // msg_1 holds lock; msg_2 queues on same session with staging + armed SLA timer.
    const s1 = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_exp_1',
      targetBotId: 'worker-ops',
      body: 'First run',
      pathOptions
    })
    const l1 = s1.acquireLease('orca_session_id:sess-deadlock-1')
    const s2 = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask_exp_2',
      targetBotId: 'worker-ops',
      body: 'Queued follow-up',
      pathOptions
    })
    const l2 = s2.acquireLease('orca_session_id:sess-deadlock-1')
    expect(l1.surfaceLockKey).toBe('resource:lock-deadlock')
    expect(l2.surfaceLockKey).toBeNull()
    expect(existsSync(join(env.writableRoot, '.orca-staging', 'ask_exp_2'))).toBe(true)

    // SLA expires for msg_1 -> msg_2 cascades to expired, timer cancelled, staging removed, lock free.
    const expiredRes = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: 'ask_exp_1',
      probeLiveness: () => 'exited',
      now: 5000
    })
    expect(expiredRes.action).toBe('expired_safe_redispatch')
    expect(expiredRes.allowRedispatch).toBe(true)
    expect(getWatchdogLease(db, 'ask_exp_1')?.state).toBe('expired')
    expect(getWatchdogLease(db, 'ask_exp_2')).toMatchObject({
      state: 'expired',
      surfaceLockKey: null
    })
    expect(lifecycle.watchdog.cancelSlaTimer('ask_exp_2')).toBe(false)
    expect(existsSync(join(env.writableRoot, '.orca-staging', 'ask_exp_2'))).toBe(false)

    // New session S2 immediately acquires the released lock with zero surface_lock_conflict.
    const redispatched = acquireFencedResourceLease(db, {
      askId: 'ask_exp_redispatch',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-deadlock-2',
      orcaSessionId: 'sess-deadlock-2',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-deadlock'],
      slaTier: 'light',
      now: 6000
    })
    expect(redispatched.state).toBe('active')
    expect(redispatched.surfaceLockKey).toBe('resource:lock-deadlock')
    resolveLease(db, 'ask_exp_redispatch', 6500)

    // msg_esc_1 escalated (unverifiable) with queued msg_esc_2 -> msg_esc_2 never receives lock,
    // and both third sessions and same session hit surface_lock_conflict.
    const esc1 = acquireFencedResourceLease(db, {
      askId: 'ask_esc_1',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-esc-1',
      orcaSessionId: 'sess-esc-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-deadlock'],
      slaTier: 'light',
      now: 7000
    })
    const esc2 = acquireFencedResourceLease(db, {
      askId: 'ask_esc_2',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-esc-1',
      orcaSessionId: 'sess-esc-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-deadlock'],
      slaTier: 'light',
      now: 7100
    })
    expect(esc1.surfaceLockKey).toBe('resource:lock-deadlock')
    expect(esc2.surfaceLockKey).toBeNull()

    expect(escalateUnverifiableSla(db, 'ask_esc_1', 8000).state).toBe('escalated')
    expect(getWatchdogLease(db, 'ask_esc_2')?.surfaceLockKey).toBeNull()

    expect(() =>
      acquireFencedResourceLease(db, {
        askId: 'ask_esc_third_session',
        targetBot: 'worker-ops',
        targetChatId: 'orca_session_id:sess-esc-3',
        orcaSessionId: 'sess-esc-3',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:lock-deadlock'],
        slaTier: 'light',
        now: 8500
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))
    expect(() =>
      acquireFencedResourceLease(db, {
        askId: 'ask_esc_same_session',
        targetBot: 'worker-ops',
        targetChatId: 'orca_session_id:sess-esc-1',
        orcaSessionId: 'sess-esc-1',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:lock-deadlock'],
        slaTier: 'light',
        now: 8600
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))
  })

  it('B-R2-02: fences interrupted sessions at Priority 0 (with or without token) and cascades queued leases to eliminate split-brain writes', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-br202-')
    const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
    const watchdog = new CrossBotAskWatchdog(db, { interruptTurn: () => {}, pathOptions })
    disposers.push(() => watchdog.dispose())

    acquireFencedResourceLease(db, {
      askId: 'ask_int_1',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-int-old',
      orcaSessionId: 'sess-int-old',
      boundProcessIncarnation: 'inc-int-old',
      boundTurnId: 'turn-old-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-split'],
      slaTier: 'light',
      now: 1000
    })
    acquireFencedResourceLease(db, {
      askId: 'ask_int_queued',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-int-old',
      orcaSessionId: 'sess-int-old',
      boundProcessIncarnation: 'inc-int-old',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-split'],
      slaTier: 'light',
      now: 1100
    })
    const oldToken = issueSessionCallerToken({
      orcaSessionId: 'sess-int-old',
      processIncarnation: 'inc-int-old',
      botId: 'worker-ops'
    })

    // Trigger 3 consecutive 0-diff command failures -> interrupted (bound_turn_id = NULL) & queued cascaded.
    for (let i = 0; i < 3; i += 1) {
      await watchdog.recordCommandFailure({
        askId: 'ask_int_1',
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'sha256:stuck',
        supportsTurnInterrupt: true,
        now: 2000 + i * 100
      })
    }
    expect(getWatchdogLease(db, 'ask_int_1')).toMatchObject({
      state: 'interrupted',
      boundTurnId: null
    })
    expect(getWatchdogLease(db, 'ask_int_queued')).toMatchObject({
      state: 'interrupted',
      surfaceLockKey: null
    })

    // New session acquires the exact same exclusive lock cleanly.
    acquireFencedResourceLease(db, {
      askId: 'ask_int_new',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-int-new',
      orcaSessionId: 'sess-int-new',
      boundProcessIncarnation: 'inc-int-new',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-split'],
      slaTier: 'light',
      now: 3000
    })
    const newToken = issueSessionCallerToken({
      orcaSessionId: 'sess-int-new',
      processIncarnation: 'inc-int-new',
      botId: 'worker-ops'
    })

    // Old interrupted session MUST be fenced with stale_fencing_token (zero split-brain).
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'a.txt' },
        targetResourceKey: 'resource:lock-split',
        callerFencing: { callerToken: oldToken.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'stale_fencing_token' }))

    // New session succeeds on the exclusive resource.
    expect(
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'a.txt' },
        targetResourceKey: 'resource:lock-split',
        callerFencing: { callerToken: newToken.token, requireCallerToken: true }
      }).allowed
    ).toBe(true)

    // Tokenless CLI targeting interrupted or expired sessions is rejected fail-closed.
    clearSessionCallerTokenRegistry()
    expect(() =>
      enforceRpcDispatcherMandateGateway(
        { getOrchestrationDb: () => db },
        'files.write',
        { sessionId: 'sess-int-old', resourceKey: 'resource:lock-split' },
        { transportCaller: LOCAL_CLI_RPC_CALLER }
      )
    ).toThrowError(expect.objectContaining({ code: 'invalid_caller_token' }))

    acquireFencedResourceLease(db, {
      askId: 'ask_exp_enrich',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-exp-enrich',
      orcaSessionId: 'sess-exp-enrich',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 4000
    })
    await watchdog.evaluateSlaDeadline({
      askId: 'ask_exp_enrich',
      probeLiveness: () => 'exited',
      now: 4500
    })
    expect(() =>
      enforceRpcDispatcherMandateGateway(
        { getOrchestrationDb: () => db },
        'files.write',
        { sessionId: 'sess-exp-enrich' },
        { transportCaller: LOCAL_CLI_RPC_CALLER }
      )
    ).toThrowError(expect.objectContaining({ code: 'invalid_caller_token' }))
  })

  it('B-R2-03: preserves boundProcessIncarnation, task-level M1 downgrade, and observe-phase read-only lock after lease resolves', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-br203-')
    await seedWorkerBundle(db, {
      botId: 'worker-m2',
      homeDir: env.homeDir,
      userDataPath: env.userDataPath,
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE'
    })

    // 1) Task-level M1_READ_AND_REPORT downgrade on an M2 bot stays enforced after lease resolves.
    const run = db.createRun({
      objective: 'Read-only audit',
      coordinatorHandle: 'coord:main',
      coordinatorPaneKey: null
    })
    const m1Task = seedTaskWithMandate(db, {
      runId: run.id,
      spec: 'Audit only',
      mandateTier: 'M1_READ_AND_REPORT'
    })
    const m1Dispatch = db.createDispatchContext({
      taskId: m1Task.id,
      assigneeHandle: 'worker:m2-m1',
      creator: { kind: 'system' },
      maxDepth: 2
    })
    acquireFencedResourceLease(db, {
      askId: 'ask_m1_task',
      dispatchId: m1Dispatch.id,
      targetBot: 'worker-m2',
      targetChatId: 'orca_session_id:sess-m1-task',
      orcaSessionId: 'sess-m1-task',
      boundProcessIncarnation: 'inc-m1-live',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:m1-only'],
      slaTier: 'light',
      now: 1000
    })
    const liveM1Token = issueSessionCallerToken({
      orcaSessionId: 'sess-m1-task',
      processIncarnation: 'inc-m1-live',
      botId: 'worker-m2'
    })
    const staleM1Token = issueSessionCallerToken({
      orcaSessionId: 'sess-m1-task',
      processIncarnation: 'inc-m1-STALE',
      botId: 'worker-m2'
    })

    resolveLease(db, 'ask_m1_task', 2000)

    expect(() =>
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'x.txt' },
        callerFencing: { callerToken: liveM1Token.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'mandate_denied' }))

    expect(() =>
      enforceMandateGateway({
        db,
        method: 'orchestration.reply',
        params: { id: 'ask_m1_task', body: 'final' },
        targetResourceKey: 'resource:m1-only',
        callerFencing: { callerToken: liveM1Token.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'resource_not_leased' }))

    expect(() =>
      enforceMandateGateway({
        db,
        method: 'orchestration.reply',
        params: { id: 'ask_m1_task', body: 'final' },
        callerFencing: { callerToken: staleM1Token.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'stale_fencing_token' }))

    expect(
      enforceMandateGateway({
        db,
        method: 'orchestration.reply',
        params: { id: 'ask_m1_task', body: 'final report' },
        callerFencing: { callerToken: liveM1Token.token, requireCallerToken: true }
      }).allowed
    ).toBe(true)

    // 2) Standing Program observe phase stays enforced for prefixed, bare-lookup, and bare-anchor formats.
    await seedObserveProgram(db, {
      programId: 'prog-obs-prefixed',
      scopeKey: 'scope-obs-prefixed',
      targetChatId: 'orca_session_id:sess-obs-1',
      userDataPath: env.userDataPath
    })
    acquireFencedResourceLease(db, {
      askId: 'ask_obs_1',
      targetBot: 'worker-m2',
      targetChatId: 'orca_session_id:sess-obs-1',
      orcaSessionId: 'sess-obs-1',
      boundProcessIncarnation: 'inc-obs-1',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1000
    })
    const obsToken = issueSessionCallerToken({
      orcaSessionId: 'sess-obs-1',
      processIncarnation: 'inc-obs-1',
      botId: 'worker-m2'
    })
    resolveLease(db, 'ask_obs_1', 2000)
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'mut.txt' },
        callerFencing: { callerToken: obsToken.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'mandate_denied' }))

    // Bare session lookup (no lease row) still matches prefixed scope_anchor_bindings.target_chat_id.
    db.db.prepare(`DELETE FROM cross_bot_watchdog_leases WHERE ask_id = 'ask_obs_1'`).run()
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'mut.txt' },
        callerFencing: { callerToken: obsToken.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'mandate_denied' }))

    // Bare scope_anchor_bindings.target_chat_id also matches a prefixed lease.targetChatId.
    await seedObserveProgram(db, {
      programId: 'prog-obs-bare',
      scopeKey: 'scope-obs-bare',
      targetChatId: 'sess-obs-bare',
      userDataPath: env.userDataPath
    })
    acquireFencedResourceLease(db, {
      askId: 'ask_obs_bare',
      targetBot: 'worker-m2',
      targetChatId: 'orca_session_id:sess-obs-bare',
      orcaSessionId: 'sess-obs-bare',
      boundProcessIncarnation: 'inc-obs-bare',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1000
    })
    const obsBareToken = issueSessionCallerToken({
      orcaSessionId: 'sess-obs-bare',
      processIncarnation: 'inc-obs-bare',
      botId: 'worker-m2'
    })
    resolveLease(db, 'ask_obs_bare', 2000)
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'mut-bare.txt' },
        callerFencing: { callerToken: obsBareToken.token, requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'mandate_denied' }))

    // 3) Legitimate non-exclusive M2 multi-stage follow-up after resolve continues to work cleanly.
    const m2Task = seedTaskWithMandate(db, {
      runId: run.id,
      spec: 'Reversible edit',
      mandateTier: 'M2_REVERSIBLE_ROUTINE'
    })
    const m2Dispatch = db.createDispatchContext({
      taskId: m2Task.id,
      assigneeHandle: 'worker:m2-ok',
      creator: { kind: 'system' },
      maxDepth: 2
    })
    acquireFencedResourceLease(db, {
      askId: 'ask_m2_ok',
      dispatchId: m2Dispatch.id,
      targetBot: 'worker-m2',
      targetChatId: 'orca_session_id:sess-m2-ok',
      orcaSessionId: 'sess-m2-ok',
      boundProcessIncarnation: 'inc-m2-ok',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1000
    })
    const m2Token = issueSessionCallerToken({
      orcaSessionId: 'sess-m2-ok',
      processIncarnation: 'inc-m2-ok',
      botId: 'worker-m2'
    })
    resolveLease(db, 'ask_m2_ok', 2000)
    expect(
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'ok.txt' },
        callerFencing: { callerToken: m2Token.token, requireCallerToken: true }
      }).allowed
    ).toBe(true)
  })
})
