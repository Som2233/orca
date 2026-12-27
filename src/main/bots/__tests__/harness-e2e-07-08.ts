// SSOT Ch.5 E2E-07 & E2E-08 (four-track CAS bypass + /clear rotation + owner priority; adaptive watchdog & SLA epoch).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CrossBotAskWatchdog } from '../../runtime/orchestration/workers/turn-stops/cross-bot-ask-watchdog'
import {
  listCasDeliverables,
  readCasDeliverable
} from '../../runtime/rpc/methods/harness/deliverables-cas-store'
import { stageReplyArtifacts } from '../../runtime/rpc/methods/orchestration/messaging/reply-artifacts'
import { ContextWaterlineGuard } from '../bot-context-waterline-guard'
import { PrimaryContextWaterlineScheduler } from '../bot-context-waterline-scheduler'
import { PrimaryInboxPriorityScheduler } from '../bot-primary-priority-scheduler'
import { acquireFencedResourceLease, getWatchdogLease } from '../execution-surface-provisioner'
import {
  classifySessionTrack,
  evaluateZeroContextHostBypass,
  executeZeroContextHostBypass
} from '../four-track-session-router'
import { createHarnessE2eEnv, createSeedRunAndTask } from './harness-e2e-fixtures'

export function registerE2e07And08(): void {
  it('E2E-07: Track 3 bypass + CAS survival after ephemeral delete, Track 1 receipt required, compact=false /clear rotation & concurrent abort, owner priority', async () => {
    const env = await createHarnessE2eEnv('e2e-07-')
    try {
      createSeedRunAndTask(env.db, { taskId: 'task_t3', mandateTier: 'M1_READ_AND_REPORT' })
      const reportSrc = join(env.workspaceDir, 'daily-audit.md')
      await fsp.writeFile(reportSrc, '# Daily Audit\nAll 15 cloud accounts green.\n', 'utf8')
      const staged = await stageReplyArtifacts({
        artifacts: [{ path: reportSrc }],
        recipientSessionId: 'sess-ephemeral-cron-1',
        stateDirectory: env.userDataPath,
        sourceBotName: 'ops-bot',
        anchorToCas: true
      })
      expect(staged).toHaveLength(1)
      const sha = staged[0]!.sha256!

      const track3 = classifySessionTrack({
        isOwnerHomeChat: false,
        hasExternalConversationLink: false,
        automationTrigger: 'schedule'
      })
      const bypassDecision = evaluateZeroContextHostBypass({
        track: track3,
        verificationPassed: true,
        mandateTier: 'M1_READ_AND_REPORT',
        hasAnomaly: false,
        artifacts: staged
      })
      expect(bypassDecision.bypass).toBe(true)
      const bypassRes = executeZeroContextHostBypass(env.db, {
        taskId: 'task_t3',
        mandateTier: 'M1_READ_AND_REPORT',
        artifacts: staged
      })
      expect(bypassRes.primaryTokensUsed).toBe(0)

      await fsp.rm(join(env.userDataPath, 'native-chat', 'sess-ephemeral-cron-1'), {
        recursive: true,
        force: true
      })
      const casList = await listCasDeliverables({ userDataPath: env.userDataPath })
      expect(casList.items.some((item) => item.sha256 === sha)).toBe(true)
      const casRead = await readCasDeliverable({
        sha256: sha,
        fileName: staged[0]!.name,
        includePreview: true,
        userDataPath: env.userDataPath
      })
      expect(casRead.previewText).toContain('All 15 cloud accounts green.')

      const track1Decision = evaluateZeroContextHostBypass({
        track: 'track1_owner_home',
        verificationPassed: true,
        mandateTier: 'M2_REVERSIBLE_ROUTINE',
        hasAnomaly: false,
        artifacts: staged
      })
      expect(track1Decision.bypass).toBe(false)
      expect(track1Decision.deliverReceiptToOrigin).toBe(true)

      const guard = new ContextWaterlineGuard()
      const t0 = 1_700_000_000_000
      guard.recordHumanInput('sess-home-1', 'x'.repeat(120_000), t0)
      let rotatedSeed = ''
      let clearCalls = 0
      const scheduler = new PrimaryContextWaterlineScheduler({
        guard,
        getDb: () => env.db,
        isPrimarySession: (id) => id === 'sess-home-1',
        resolveCanonicalSessionId: () => 'orca_session_id:root-home',
        onRotated: (seed) => {
          rotatedSeed = seed
        },
        getHost: () => ({
          deps: {
            store: { getRecord: () => ({ provider: 'aider', lease: { runtimeFence: 1 } }) },
            agents: { capabilities: () => ({ compact: false }) }
          },
          conversationCommand: async (_caller, params) => {
            clearCalls += 1
            return params.shouldAbortIdleClear?.()
              ? { ok: false, refusal: { message: 'aborted_concurrent_wakeup' } }
              : { ok: true }
          }
        })
      })
      const rot = await scheduler.evaluateSession('sess-home-1', t0 + 20 * 60 * 1000)
      expect(rot.rotated).toBe(true)
      expect(clearCalls).toBe(1)
      expect(rotatedSeed).toContain('Control-Plane Situation')

      guard.recordHumanInput('sess-home-1', 'y'.repeat(120_000), t0 + 21 * 60_000)
      const abortScheduler = new PrimaryContextWaterlineScheduler({
        guard,
        getDb: () => env.db,
        isPrimarySession: () => true,
        resolveCanonicalSessionId: () => 'orca_session_id:root-home',
        getHost: () => ({
          deps: {
            store: { getRecord: () => ({ provider: 'aider', lease: { runtimeFence: 1 } }) },
            agents: { capabilities: () => ({ compact: false }) }
          },
          conversationCommand: async (_caller, params) => {
            guard.recordHumanInput('sess-home-1', 'Wait, stop!', t0 + 50 * 60_000)
            return params.shouldAbortIdleClear?.()
              ? { ok: false, refusal: { message: 'concurrent_wakeup_aborted' } }
              : { ok: true }
          }
        })
      })
      const aborted = await abortScheduler.evaluateSession('sess-home-1', t0 + 45 * 60_000)
      expect(aborted.rotated).toBe(false)

      const inbox = new PrimaryInboxPriorityScheduler()
      const order: string[] = []
      let releaseFirst!: () => void
      const firstStarted = new Promise<void>((r) => {
        releaseFirst = r
      })
      const p1 = inbox.enqueue({
        sessionId: 'sess-home-1',
        priority: 'background',
        run: async () => {
          await firstStarted
          order.push('bg-1')
        }
      })
      const p2 = inbox.enqueue({
        sessionId: 'sess-home-1',
        priority: 'background',
        run: async () => {
          order.push('bg-2')
        }
      })
      const p3 = inbox.enqueue({
        sessionId: 'sess-home-1',
        priority: 'owner',
        run: async () => {
          order.push('owner-1')
        }
      })
      releaseFirst()
      await Promise.all([p1, p2, p3])
      expect(order).toEqual(['bg-1', 'owner-1', 'bg-2'])
    } finally {
      await env.cleanup()
    }
  })

  it('E2E-08: adaptive watchdog host-derived heartbeat, 0-diff 3x interrupt vs changed-diff TDD reset, non-interruptible SLA fallback, unverifiable epoch bump', async () => {
    const env = await createHarnessE2eEnv('e2e-08-')
    try {
      const lease = acquireFencedResourceLease(env.db, {
        askId: 'ask_wd',
        dispatchId: 'dsp_wd',
        targetBot: 'bot-dev',
        targetChatId: 'chat-dev',
        orcaSessionId: 'sess-dev-1',
        boundProcessIncarnation: 'proc-dev',
        boundTurnId: 'turn-dev-1',
        primarySurfaceKind: 'git_worktree',
        slaTier: 'light',
        now: 1000
      })
      const interruptedTargets: string[] = []
      const watchdog = new CrossBotAskWatchdog(env.db, {
        now: () => 5000,
        interruptTurn: (target) => {
          interruptedTargets.push(target)
        },
        memoryRoot: env.memoryRoot
      })

      expect(watchdog.recordHostActivity({ orcaSessionId: 'sess-dev-1' }, 'tool_hook')).toBe(1)
      expect(getWatchdogLease(env.db, lease.askId)?.heartbeatAt).toBe(5000)

      await watchdog.recordCommandFailure({
        askId: lease.askId,
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'diff-a',
        supportsTurnInterrupt: true,
        interruptTarget: 'chat-dev',
        scopeKey: 'repo-orca'
      })
      await watchdog.recordCommandFailure({
        askId: lease.askId,
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'diff-b',
        supportsTurnInterrupt: true,
        interruptTarget: 'chat-dev',
        scopeKey: 'repo-orca'
      })
      expect(interruptedTargets).toHaveLength(0)

      await watchdog.recordCommandFailure({
        askId: lease.askId,
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'diff-b',
        supportsTurnInterrupt: true,
        interruptTarget: 'chat-dev',
        scopeKey: 'repo-orca'
      })
      const r3 = await watchdog.recordCommandFailure({
        askId: lease.askId,
        commandKey: 'pnpm test',
        workspaceDiffFingerprint: 'diff-b',
        supportsTurnInterrupt: true,
        interruptTarget: 'chat-dev',
        scopeKey: 'repo-orca'
      })
      expect(r3.interrupted).toBe(true)
      expect(interruptedTargets).toEqual(['chat-dev'])

      const lease2 = acquireFencedResourceLease(env.db, {
        askId: 'ask_unverifiable',
        dispatchId: 'dsp_unv',
        targetBot: 'bot-remote',
        targetChatId: 'chat-remote',
        orcaSessionId: 'sess-remote',
        boundProcessIncarnation: 'proc-remote',
        boundTurnId: 'turn-r1',
        primarySurfaceKind: 'exclusive_resource',
        surfaceLockKey: 'resource:acct:remote-1',
        slaTier: 'light',
        now: 1000
      })
      const slaOutcome = await watchdog.evaluateSlaDeadline({
        askId: lease2.askId,
        supportsTurnInterrupt: false,
        interruptTarget: 'chat-remote',
        probeLiveness: async () => 'unverifiable' as const
      })
      expect(slaOutcome.action).toBe('escalated_frozen')
      const afterUnv = getWatchdogLease(env.db, lease2.askId)
      expect(afterUnv?.state).toBe('escalated')
      expect(afterUnv?.boundTurnId).toBeNull()
      expect(afterUnv?.leaseEpoch).toBe(lease2.leaseEpoch + 1)
    } finally {
      await env.cleanup()
    }
  })
}
