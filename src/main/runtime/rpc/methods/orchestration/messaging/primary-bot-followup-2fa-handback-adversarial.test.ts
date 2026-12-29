import { existsSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareCrossBotDispatchSurface } from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  acquireFencedResourceLease,
  getWatchdogLease,
  pauseForAuthChallenge,
  resolveLease
} from '../../../../../bots/execution-surface-provisioner'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { freezeLeaseForAuthChallenge } from '../../../../orchestration/workers/turn-stops/auth-challenge-guard'
import { buildLiveHarnessMcpCallbacks } from '../../../../orchestration/workers/turn-stops/harness-mcp-live-callbacks'
import {
  armRuntimeWatchdogLease,
  cancelRuntimeWatchdogLease,
  installHarnessRuntimeLifecycle,
  resumeRuntimeAuthChallengeLease
} from '../../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { clearSessionCallerTokenRegistry } from '../../../dispatch/caller-session-token-registry'
import { executeOrchestrationHandBack } from './handback-method'
import {
  createAdversarialTempEnv,
  seedWorkerBundle
} from './primary-bot-followup-adversarial.test-fixture'

describe('Round 2 2FA SLA guard, handback lease release, and monotonic handover epoch (B-R2-04, M-R2-01, m-R2-01)', () => {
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

  it('B-R2-04: cancels SLA timer on 2FA freeze (direct, CLI, MCP), guards evaluateSlaDeadline/recordCommandFailure, and resumes cleanly', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-br204-')
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: env.userDataPath,
      memoryRoot: join(env.root, 'memory')
    })
    disposers.push(lifecycle.dispose)

    const lease = acquireFencedResourceLease(db, {
      askId: 'ask_2fa_sla',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-2fa-1',
      orcaSessionId: 'sess-2fa-1',
      boundTurnId: 'turn-2fa-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-2fa'],
      slaTier: 'light',
      now: 1000
    })
    expect(armRuntimeWatchdogLease(db, lease)).toBe(true)

    const frozen = await freezeLeaseForAuthChallenge(db, {
      askId: 'ask_2fa_sla',
      reason: 'auth_challenge:2fa',
      channel: 'builtin_browser',
      memoryRoot: join(env.root, 'memory'),
      now: 2000
    })
    expect(frozen.lease.state).toBe('paused_auth_challenge')
    expect(cancelRuntimeWatchdogLease(db, 'ask_2fa_sla')).toBe(false)

    // Direct evaluateSlaDeadline (even with exited liveness) MUST NOT overwrite paused_auth_challenge.
    const slaResult = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: 'ask_2fa_sla',
      probeLiveness: () => 'exited',
      now: 999_000
    })
    expect(slaResult.action).toBe('ignored_inactive_lease')
    expect(slaResult.allowRedispatch).toBe(false)
    expect(getWatchdogLease(db, 'ask_2fa_sla')).toMatchObject({
      state: 'paused_auth_challenge',
      leaseEpoch: frozen.frozenEpoch,
      surfaceLockKey: 'resource:lock-2fa'
    })

    // Direct recordCommandFailure (even 3 consecutive 0-diff calls) MUST NOT mutate paused_auth_challenge.
    for (let i = 0; i < 3; i += 1) {
      const failRes = await lifecycle.watchdog.recordCommandFailure({
        askId: 'ask_2fa_sla',
        commandKey: 'curl api',
        workspaceDiffFingerprint: 'sha256:same',
        now: 1_000_000 + i * 100
      })
      expect(failRes.interrupted).toBe(false)
      expect(failRes.interruptStrategy).toBe('none')
    }
    expect(getWatchdogLease(db, 'ask_2fa_sla')?.state).toBe('paused_auth_challenge')

    // Competing cron session still hits surface_lock_conflict while frozen.
    expect(() =>
      acquireFencedResourceLease(db, {
        askId: 'ask_2fa_cron',
        targetBot: 'worker-ops',
        targetChatId: 'orca_session_id:sess-cron',
        orcaSessionId: 'sess-cron',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:lock-2fa'],
        slaTier: 'light',
        now: 1_001_000
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))

    // Owner finishes 2FA after original 5m SLA -> resume refreshes deadlines and stays active past real tick.
    const resumed = resumeRuntimeAuthChallengeLease(db, {
      askId: 'ask_2fa_sla',
      newTurnId: 'turn-2fa-2',
      now: 1_002_000
    })
    expect(resumed).toMatchObject({
      state: 'active',
      boundTurnId: 'turn-2fa-2',
      leaseEpoch: frozen.frozenEpoch + 1
    })
    expect(resumed.slaDeadlineAt).toBeGreaterThan(1_002_000)
    expect(resumed.expiresAt).toBeGreaterThan(1_002_000)
    await new Promise<void>((resolve) => {
      // ast-grep-ignore: test-no-real-time-wait -- B-R3-01 waits a real macrotask tick to prove no 0ms SLA timer fires on resume
      setTimeout(resolve, 35)
    })
    expect(getWatchdogLease(db, 'ask_2fa_sla')?.state).toBe('active')
    expect(cancelRuntimeWatchdogLease(db, 'ask_2fa_sla')).toBe(true)

    // TOCTOU race: lease pauses for 2FA while probeLiveness() is awaiting -> SQL guard ignores expiry.
    const toctouRes = await lifecycle.watchdog.evaluateSlaDeadline({
      askId: 'ask_2fa_sla',
      probeLiveness: async () => {
        pauseForAuthChallenge(db, 'ask_2fa_sla', 1_003_000)
        return 'exited' as const
      },
      now: 1_004_000
    })
    expect(toctouRes.action).toBe('ignored_inactive_lease')
    expect(toctouRes.allowRedispatch).toBe(false)
    expect(getWatchdogLease(db, 'ask_2fa_sla')?.state).toBe('paused_auth_challenge')

    // CLI & MCP handback --reason auth_challenge also cancel SLA timers while keeping lock frozen.
    const hbRun = db.createRun({
      objective: '2FA handback',
      coordinatorHandle: 'orca_session_id:coord-2fa',
      coordinatorPaneKey: null
    })
    const askAuthCli = db.insertMessage({
      from: 'orca_session_id:coord-2fa',
      to: 'orca_session_id:sess-2fa-cli',
      subject: 'CLI 2FA',
      body: 'Login',
      runId: hbRun.id
    })
    const cliAuthLease = acquireFencedResourceLease(db, {
      askId: askAuthCli.id,
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-2fa-cli',
      orcaSessionId: 'sess-2fa-cli',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-2fa-cli'],
      slaTier: 'light',
      now: 1_005_000
    })
    expect(armRuntimeWatchdogLease(db, cliAuthLease)).toBe(true)
    await executeOrchestrationHandBack(
      { getOrchestrationDb: () => db, notifyMessageArrived: () => {} },
      { id: askAuthCli.id, reason: 'auth_challenge', note: 'OTP required' }
    )
    expect(getWatchdogLease(db, askAuthCli.id)?.state).toBe('paused_auth_challenge')
    expect(cancelRuntimeWatchdogLease(db, askAuthCli.id)).toBe(false)
    expect(() =>
      acquireFencedResourceLease(db, {
        askId: 'ask_2fa_cli_competing',
        targetBot: 'worker-ops',
        targetChatId: 'orca_session_id:sess-other-2fa',
        orcaSessionId: 'sess-other-2fa',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:lock-2fa-cli'],
        slaTier: 'light',
        now: 1_006_000
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))

    const askAuthMcp = db.insertMessage({
      from: 'orca_session_id:coord-2fa',
      to: 'orca_session_id:sess-2fa-mcp',
      subject: 'MCP 2FA',
      body: 'CAPTCHA',
      runId: hbRun.id
    })
    const mcpAuthLease = acquireFencedResourceLease(db, {
      askId: askAuthMcp.id,
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-2fa-mcp',
      orcaSessionId: 'sess-2fa-mcp',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:lock-2fa-mcp'],
      slaTier: 'light',
      now: 1_007_000
    })
    expect(armRuntimeWatchdogLease(db, mcpAuthLease)).toBe(true)
    const mcpAuthCallbacks = buildLiveHarnessMcpCallbacks({
      db,
      watchdog: lifecycle.watchdog,
      userDataPath: env.userDataPath,
      memoryRoot: join(env.root, 'memory')
    })
    await mcpAuthCallbacks.onOrchestrationHandback!(
      { id: askAuthMcp.id, reason: 'auth_challenge', note: 'CAPTCHA gate' },
      {
        botId: 'worker-ops',
        orcaSessionId: 'sess-2fa-mcp',
        askId: askAuthMcp.id,
        dispatchId: null,
        callerToken: 'test-mcp-token'
      }
    )
    expect(getWatchdogLease(db, askAuthMcp.id)?.state).toBe('paused_auth_challenge')
    expect(cancelRuntimeWatchdogLease(db, askAuthMcp.id)).toBe(false)
  })

  it('M-R2-01 & m-R2-01: releases lease, staging, and SLA timer BEFORE coordinator wakeup on CLI & MCP handback (misrouted/out_of_scope) and monotonically increments promoted epoch', async () => {
    const db = openDb()
    const env = await createAdversarialTempEnv(tempDirs, 'orca-mr201-')
    const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
    await seedWorkerBundle(db, {
      botId: 'worker-ops',
      ...pathOptions,
      writablePaths: [env.writableRoot],
      exclusiveResources: ['resource:acct-handback']
    })
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: env.userDataPath,
      pathOptions
    })
    disposers.push(lifecycle.dispose)

    // 1) CLI executeOrchestrationHandBack (misrouted) releases lock BEFORE notifyMessageArrived.
    const run = db.createRun({
      objective: 'Handback test',
      coordinatorHandle: 'orca_session_id:coord-1',
      coordinatorPaneKey: null
    })
    const ask1 = db.insertMessage({
      from: 'orca_session_id:coord-1',
      to: 'orca_session_id:worker-hb-1',
      subject: 'Misrouted ask',
      body: 'Do task',
      runId: run.id
    })
    const surf1 = await prepareCrossBotDispatchSurface({
      db,
      askId: ask1.id,
      targetBotId: 'worker-ops',
      body: 'Do task',
      pathOptions
    })
    surf1.acquireLease('orca_session_id:worker-hb-1')
    const staging1 = join(env.writableRoot, '.orca-staging', ask1.id)
    expect(existsSync(staging1)).toBe(true)

    let redispatchedInsideCliCallback = false
    await executeOrchestrationHandBack(
      {
        getOrchestrationDb: () => db,
        notifyMessageArrived: () => {
          const replacement = acquireFencedResourceLease(db, {
            askId: 'ask_cli_redispatch',
            targetBot: 'worker-ops',
            targetChatId: 'orca_session_id:worker-hb-2',
            orcaSessionId: 'worker-hb-2',
            primarySurfaceKind: 'exclusive_resource',
            exclusiveResources: ['resource:acct-handback'],
            slaTier: 'light',
            now: 3000
          })
          redispatchedInsideCliCallback = replacement.state === 'active'
        }
      },
      { id: ask1.id, reason: 'misrouted', note: 'Wrong team' }
    )
    expect(redispatchedInsideCliCallback).toBe(true)
    expect(getWatchdogLease(db, ask1.id)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(ask1.id)).toBe(false)
    expect(existsSync(staging1)).toBe(false)
    resolveLease(db, 'ask_cli_redispatch', 3500)

    // 2) MCP onOrchestrationHandback (out_of_scope) releases lock, timer, and staging BEFORE wakeup.
    const ask2 = db.insertMessage({
      from: 'orca_session_id:coord-1',
      to: 'orca_session_id:worker-hb-mcp',
      subject: 'Out of scope ask',
      body: 'Do out of scope task',
      runId: run.id
    })
    const surf2 = await prepareCrossBotDispatchSurface({
      db,
      askId: ask2.id,
      targetBotId: 'worker-ops',
      body: 'Do out of scope task',
      pathOptions
    })
    surf2.acquireLease('orca_session_id:worker-hb-mcp')
    const staging2 = join(env.writableRoot, '.orca-staging', ask2.id)
    expect(existsSync(staging2)).toBe(true)

    let redispatchedInsideMcpCallback = false
    const mcp = buildLiveHarnessMcpCallbacks({
      db,
      watchdog: lifecycle.watchdog,
      userDataPath: env.userDataPath,
      notifyMessageArrived: () => {
        const replacement = acquireFencedResourceLease(db, {
          askId: 'ask_mcp_redispatch',
          targetBot: 'worker-ops',
          targetChatId: 'orca_session_id:worker-hb-3',
          orcaSessionId: 'worker-hb-3',
          primarySurfaceKind: 'exclusive_resource',
          exclusiveResources: ['resource:acct-handback'],
          slaTier: 'light',
          now: 4000
        })
        redispatchedInsideMcpCallback = replacement.state === 'active'
      }
    })
    await mcp.onOrchestrationHandback!(
      { id: ask2.id, reason: 'out_of_scope', note: 'Outside capability' },
      {
        botId: 'worker-ops',
        orcaSessionId: 'worker-hb-mcp',
        askId: ask2.id,
        dispatchId: null,
        callerToken: 'test-mcp-token'
      }
    )
    expect(redispatchedInsideMcpCallback).toBe(true)
    expect(getWatchdogLease(db, ask2.id)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(ask2.id)).toBe(false)
    expect(existsSync(staging2)).toBe(false)
    resolveLease(db, 'ask_mcp_redispatch', 4500)

    // 3) m-R2-01: promoteQueuedSameSessionSurfaceLock strictly increases lease_epoch monotonically.
    const epoch1 = acquireFencedResourceLease(db, {
      askId: 'ask_ep_1',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-ep',
      orcaSessionId: 'sess-ep',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:acct-epoch'],
      slaTier: 'light',
      now: 5000
    })
    const epoch2 = acquireFencedResourceLease(db, {
      askId: 'ask_ep_2',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-ep',
      orcaSessionId: 'sess-ep',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:acct-epoch'],
      slaTier: 'light',
      now: 5100
    })
    const epoch3 = acquireFencedResourceLease(db, {
      askId: 'ask_ep_3',
      targetBot: 'worker-ops',
      targetChatId: 'orca_session_id:sess-ep',
      orcaSessionId: 'sess-ep',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:acct-epoch'],
      slaTier: 'light',
      now: 5200
    })
    expect(epoch1.leaseEpoch).toBe(1)
    expect(epoch2.leaseEpoch).toBe(2)
    expect(epoch3.leaseEpoch).toBe(3)

    const resolved1 = resolveLease(db, 'ask_ep_1', 6000)
    const promoted2 = getWatchdogLease(db, 'ask_ep_2')!
    expect(promoted2.surfaceLockKey).toBe('resource:acct-epoch')
    expect(promoted2.leaseEpoch).toBeGreaterThan(resolved1.leaseEpoch)
    expect(promoted2.leaseEpoch).toBe(4)
    expect(promoted2.updatedAt).toBe(6000)

    const resolved2 = resolveLease(db, 'ask_ep_2', 7000)
    const promoted3 = getWatchdogLease(db, 'ask_ep_3')!
    expect(promoted3.surfaceLockKey).toBe('resource:acct-epoch')
    expect(promoted3.leaseEpoch).toBeGreaterThan(resolved2.leaseEpoch)
    expect(promoted3.leaseEpoch).toBe(6)
    expect(promoted3.updatedAt).toBe(7000)
  })
})
