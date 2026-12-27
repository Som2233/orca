import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveHarnessAutomationTargetPolicy } from '../../shared/automation-bot-target'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { resolveBotAutomationRunTarget } from '../automations/bot-run-target'
import { isSkippedPrecheckOutcome } from '../../shared/automations/launch/automation-precheck'
import {
  AutomationRunCompletionWatcher,
  isZeroMemoryWriteAutomationOutcome
} from '../automations/observation/run-completion-watcher'
import {
  chatMailPlace,
  resolveTrack2SideChatReplyRoute,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  ANOMALY_SUMMARY_COALESCE_WINDOW_MS,
  SlidingWindowMailCoalescer
} from '../runtime/orchestration/mailbox/structured-mail/structured-mail-coalesce'
import { stageReplyArtifacts } from '../runtime/rpc/methods/orchestration/messaging/reply-artifacts'
import {
  buildControlPlaneSituationBlock,
  CONTROL_PLANE_SITUATION_MAX_TOKENS,
  ContextWaterlineGuard,
  estimateCjkSafeContextUsage,
  estimateUtf8ByteFallbackUsage,
  PRIMARY_IDLE_ROTATION_MS,
  shouldRotatePrimaryContext
} from './bot-context-waterline-guard'
import { PrimaryContextWaterlineScheduler } from './bot-context-waterline-scheduler'
import {
  PrimaryInboxPriorityScheduler,
  resolvePrimaryDeliveryMode
} from './bot-primary-priority-scheduler'
import { createBotTurnContext } from './bot-turn-context'
import {
  classifySessionTrack,
  evaluateZeroContextHostBypass,
  executeZeroContextHostBypass
} from './four-track-session-router'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('SRC-20: PrimaryInboxPriorityScheduler', () => {
  it('drains verified Owner queue ahead of background mail, passively adapts steering=inject vs queue, and interrupts ONLY on emergencyStop', async () => {
    const scheduler = new PrimaryInboxPriorityScheduler()
    const order: string[] = []
    const interrupts: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const p1 = scheduler.enqueue({
      sessionId: 'primary-1',
      priority: 'background',
      run: async () => {
        order.push('bg-1-start')
        await firstGate
        order.push('bg-1-end')
      }
    })
    const p2 = scheduler.enqueue({
      sessionId: 'primary-1',
      priority: 'background',
      run: async () => {
        order.push('bg-2')
      }
    })
    const p3 = scheduler.enqueue({
      sessionId: 'primary-1',
      priority: 'owner',
      capabilities: { steering: 'queue' },
      isTurnRunning: true,
      interruptTurn: async (id) => {
        interrupts.push(id)
      },
      run: async (mode) => {
        order.push(`owner-1:${mode}`)
      }
    })

    releaseFirst()
    await Promise.all([p1, p2, p3])
    expect(order).toEqual(['bg-1-start', 'bg-1-end', 'owner-1:queue', 'bg-2'])
    expect(interrupts).toEqual([])

    // Passive steering === 'inject' smooth mid-turn injection
    expect(resolvePrimaryDeliveryMode('owner', { steering: 'inject' }, true)).toBe('inject')
    expect(resolvePrimaryDeliveryMode('owner', { steering: 'queue' }, true)).toBe('queue')
    expect(resolvePrimaryDeliveryMode('background', { steering: 'inject' }, true)).toBe('queue')

    // Mid-turn interrupt ONLY on explicit Owner emergencyStop
    const modes: string[] = []
    await scheduler.enqueue({
      sessionId: 'primary-1',
      priority: 'owner',
      capabilities: { steering: 'inject' },
      isTurnRunning: true,
      emergencyStop: true,
      interruptTurn: async (id) => {
        interrupts.push(id)
      },
      run: async (mode) => {
        modes.push(mode)
      }
    })
    expect(interrupts).toEqual(['primary-1'])
    expect(modes).toEqual(['inject'])
  })
})

describe('SRC-21: 4-layer primary long-context loop & serial /clear lineage rotation', () => {
  it('estimates CJK-safe tokens, enforces 35k/45k/25-turn thresholds only when idle or 02:30, aborts on concurrent wakeup, preserves canonicalOrcaSessionId, and re-injects <=1200 tok block after compaction', async () => {
    const dir = makeTempDir('orca-w2b-clear-')
    const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
    try {
      expect(estimateCjkSafeContextUsage('你好世界abc')).toBe(Math.ceil(4 * 1.5 + 3 / 3))
      expect(estimateUtf8ByteFallbackUsage(18)).toBe(10)

      const now = new Date(2026, 11, 27, 14, 0, 0).getTime()
      const idleAt = now - PRIMARY_IDLE_ROTATION_MS
      const activeAt = now - 60_000
      const maintenanceSlot = new Date(2026, 11, 27, 2, 35, 0).getTime()

      expect(
        shouldRotatePrimaryContext({
          estimatedTokens: 35_000,
          turnCount: 5,
          supportsCompact: false,
          lastHumanInputAt: activeAt,
          nowMs: now
        }).shouldRotate
      ).toBe(false)
      expect(
        shouldRotatePrimaryContext({
          estimatedTokens: 35_000,
          turnCount: 5,
          supportsCompact: false,
          lastHumanInputAt: idleAt,
          nowMs: now
        }).shouldRotate
      ).toBe(true)
      expect(
        shouldRotatePrimaryContext({
          estimatedTokens: 44_999,
          turnCount: 24,
          supportsCompact: true,
          lastHumanInputAt: idleAt,
          nowMs: now
        }).shouldRotate
      ).toBe(false)
      expect(
        shouldRotatePrimaryContext({
          estimatedTokens: 45_000,
          turnCount: 5,
          supportsCompact: true,
          lastHumanInputAt: activeAt,
          nowMs: maintenanceSlot
        }).shouldRotate
      ).toBe(true)
      expect(
        shouldRotatePrimaryContext({
          estimatedTokens: 5_000,
          turnCount: 25,
          supportsCompact: true,
          lastHumanInputAt: idleAt,
          nowMs: now
        }).shouldRotate
      ).toBe(true)

      // Seed SQLite state and verify situation block <= 1200 tok
      const situationBlock = buildControlPlaneSituationBlock(db, {
        scopeIndexes: ['scopes/acct-prod/SCOPE.md', 'scopes/repo-core/SCOPE.md']
      })
      expect(situationBlock).toContain('[Orca Control-Plane Situation Block')
      expect(estimateCjkSafeContextUsage(situationBlock)).toBeLessThanOrEqual(
        CONTROL_PLANE_SITUATION_MAX_TOKENS
      )

      // Test ContextWaterlineGuard rotation preserving canonicalOrcaSessionId lineage
      const guard = new ContextWaterlineGuard()
      const rootId = '11111111-1111-4111-8111-111111111111'
      const childId = '22222222-2222-4222-8222-222222222222'
      guard.recordHumanInput(rootId, 'Please monitor the build pipeline', idleAt)
      guard.recordAssistantOutput(rootId, 'ok', 36_000)

      // Concurrent wakeup aborts /clear safely
      const aborted = await guard.evaluateAndMaybeRotate({
        sessionId: rootId,
        db,
        supportsCompact: false,
        frozenPrefix: 'FROZEN_PREFIX',
        resolveCanonicalSessionId: (id) => id,
        executeSerialClear: async () => {
          guard.recordLateReplyWakeup(rootId)
          return { ok: true, replacementSessionId: childId }
        },
        nowMs: now
      })
      expect(aborted).toEqual({ rotated: false, abortedReason: 'concurrent_wakeup_during_clear' })

      // Clean idle /clear rotates and preserves canonicalOrcaSessionId -> childId routing
      const rootOrcaId = parseOrcaSessionAddress(`orca_session_id:${rootId}`)!
      const childOrcaId = parseOrcaSessionAddress(`orca_session_id:${childId}`)!
      const records = new Map<string, ReturnType<AgentSessionRecordReader['getRecord']>>([
        [
          rootId,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal lineage record stub for /clear successor walk.
          {
            sessionId: rootId,
            location: { executionHostId: 'local', workspaceId: 'ws-1' },
            conversationCommand: {
              command: 'clear',
              phase: 'committed',
              replacementSessionId: childId
            }
          } as unknown as ReturnType<AgentSessionRecordReader['getRecord']>
        ],
        [
          childId,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal lineage record stub for terminal child session.
          {
            sessionId: childId,
            location: { executionHostId: 'local', workspaceId: 'ws-1' }
          } as unknown as ReturnType<AgentSessionRecordReader['getRecord']>
        ]
      ])
      const store: AgentSessionRecordReader = {
        getRecord: (id) => records.get(id) ?? null,
        listRecords: () =>
          [...records.values()].filter((r): r is NonNullable<typeof r> => r !== null),
        listClearedFrom: (id) => (id === childId ? [rootId] : [])
      }

      const rotated = await guard.evaluateAndMaybeRotate({
        sessionId: rootId,
        db,
        supportsCompact: false,
        frozenPrefix: 'FROZEN_PREFIX',
        resolveCanonicalSessionId: (id) =>
          canonicalOrcaSessionId(
            parseOrcaSessionAddress(`orca_session_id:${id}`) ?? rootOrcaId,
            store
          ),
        executeSerialClear: async () => ({ ok: true, replacementSessionId: childId }),
        nowMs: now
      })
      expect(rotated.rotated).toBe(true)
      if (rotated.rotated) {
        expect(rotated.rootSessionId).toBe(rootId)
        expect(rotated.childSessionId).toBe(childId)
        expect(rotated.situationBlockTokens).toBeLessThanOrEqual(CONTROL_PLANE_SITUATION_MAX_TOKENS)
        expect(rotated.seedText).toContain('FROZEN_PREFIX')
        expect(rotated.seedText).toContain('[Recent Owner Turns Excerpt]')
      }
      // Late cross-bot reply addressed to rootId resolves to live childId via /clear lineage!
      const liveTarget = resolveLineageRunningSession(store, rootId)
      expect(liveTarget.kind).toBe('here')
      if (liveTarget.kind === 'here') {
        expect(liveTarget.sessionId).toBe(childId)
      }
      expect(canonicalOrcaSessionId(childOrcaId, store)).toBe(rootId)

      // Hook compacted(sessionId) in createBotTurnContext re-injects situation block and rolls back on unrun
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
        () => situationBlock
      )
      turnCtx.launched(
        rootId,
        'primary',
        dir,
        { soul: null, memory: null },
        true,
        { block: 'rules', name: 'Chief', delivered: true, recorded: 'rules', rebuilt: false },
        false
      )
      turnCtx.compacted?.(rootId)
      const plan1 = await turnCtx.plan(
        rootId,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'status?' }] },
        undefined,
        'turn-compact-1'
      )
      expect(plan1?.text).toContain('[Orca Control-Plane Situation Block')
      plan1?.given({ instructionsRecorded: true })
      // Unrun rolls back so the next turn still receives the situation block!
      turnCtx.unrun?.(rootId, 'turn-compact-1')
      const plan2 = await turnCtx.plan(
        rootId,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'status again?' }] },
        undefined,
        'turn-compact-2'
      )
      expect(plan2?.text).toContain('[Orca Control-Plane Situation Block')
    } finally {
      db.close()
    }
  })
})

describe('SRC-22 & SRC-23: Ephemeral Track 3/4 automations, zero-noise precheck, CAS persistence & 4-track routing', () => {
  it('enforces runsIn=new and letBotReact=false for primary/harness bots and produces 0 memory writes on skipped_precheck and NO_REPLY', async () => {
    const policy = resolveHarnessAutomationTargetPolicy(
      { runsIn: 'chat', letBotReact: true },
      { isPrimaryOrHarnessBot: true, trigger: 'schedule' }
    )
    expect(policy).toEqual({ runsIn: 'new', letBotReact: false, ephemeral: true })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot test fixture for automation target resolution.
    const primaryBot = {
      id: 'bot-primary',
      name: 'Chief',
      agent: 'claude',
      folderWorkspaceId: 'folder-1',
      harnessRole: 'primary-router',
      createdAt: 1,
      updatedAt: 1
    } as unknown as Bot
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal FolderWorkspace test fixture.
    const folderFixture = {
      id: 'folder-1',
      folderPath: '/tmp/chief',
      name: 'Chief',
      createdAt: 1
    } as unknown as FolderWorkspace
    const resolved = resolveBotAutomationRunTarget(
      {
        getSettings: () => ({ botsEnabled: true }),
        getBots: () => [primaryBot],
        getFolderWorkspaces: () => [folderFixture],
        getUI: () => ({ primaryBotId: 'bot-primary' })
      },
      { botId: 'bot-primary', runsIn: 'chat', resultsTo: 'chat', letBotReact: true },
      'event'
    )
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.runsIn).toBe('new')
    }

    expect(isSkippedPrecheckOutcome({ exitCode: 1, timedOut: false, error: null })).toBe(true)
    expect(isSkippedPrecheckOutcome({ exitCode: 0, timedOut: false, error: null })).toBe(false)
    expect(isZeroMemoryWriteAutomationOutcome({ status: 'skipped_precheck' })).toBe(true)
    expect(
      isZeroMemoryWriteAutomationOutcome({
        status: 'completed',
        outputSnapshot: { content: 'NO_REPLY' }
      })
    ).toBe(true)

    // AutomationRunCompletionWatcher never invokes onMemoryCandidate for NO_REPLY
    const onMemoryCandidate = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomationRun test fixture.
    const run = {
      id: 'run-1',
      automationId: 'auto-1',
      title: 'Cron check',
      trigger: 'scheduled' as const,
      status: 'dispatched' as const,
      scheduledFor: 1000,
      createdAt: 1000,
      workspaceId: 'folder:folder-1',
      sessionKind: 'chat' as const,
      chatSessionId: 'chat-ephemeral-1',
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: null,
      error: null
    } as unknown as AutomationRun
    const watcher = new AutomationRunCompletionWatcher({
      observer: {
        resolveRunTerminal: () => 'chat-ephemeral-1',
        observeCompletion: async () => ({
          status: 'completed',
          outputSnapshot: {
            format: 'plain_text',
            content: 'NO_REPLY',
            capturedAt: 2000,
            truncated: false
          }
        })
      },
      readRun: () => run,
      markDispatchResult: async (result, onAccepted) => {
        onAccepted?.({
          ...run,
          status: result.status,
          outputSnapshot: result.outputSnapshot ?? null
        })
      },
      onMemoryCandidate
    })
    watcher.watch(run)
    await vi.waitFor(() => {
      expect(watcher).toBeDefined()
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(onMemoryCandidate).not.toHaveBeenCalled()
    watcher.dispose()
  })

  it('persists deliverables-cas across Track 3 ephemeral deletion, bypasses ONLY Track 3/4 green tasks, delivers receipts+cards for Track 1/2, routes Track 2 Side Chat & coalesces over 60s window', async () => {
    const dir = makeTempDir('orca-w2b-cas-')
    const stateDir = join(dir, 'state')
    const sourceReport = join(dir, 'report.md')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(sourceReport, '# Quarterly Summary\nAll metrics green.\n', 'utf8')

    // Stage into Track 3 ephemeral session, then delete the ephemeral session directory
    const ephemeralSessionId = 'ephemeral-cron-session-1'
    const staged = await stageReplyArtifacts({
      artifacts: [{ path: sourceReport, title: 'Quarterly Summary' }],
      recipientSessionId: ephemeralSessionId,
      stateDirectory: stateDir,
      sourceBotName: 'Analyst'
    })
    expect(staged).toHaveLength(1)
    const artifact = staged[0]!
    expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/)

    // Delete ephemeral session folder completely
    rmSync(join(stateDir, 'agent-sessions', ephemeralSessionId), { recursive: true, force: true })
    const casPath = join(stateDir, 'deliverables-cas', artifact.sha256!, artifact.name)
    expect(existsSync(casPath)).toBe(true)
    expect(readFileSync(casPath, 'utf8')).toContain('Quarterly Summary')

    // Track 3 green task qualifies for Zero-Context Host Bypass (0 primary tokens, 0 Track 1 noise)
    const track3 = classifySessionTrack({
      isOwnerHomeChat: false,
      hasExternalConversationLink: false,
      automationTrigger: 'schedule'
    })
    expect(track3).toBe('track3_cron_ephemeral')
    const bypassDecision = evaluateZeroContextHostBypass({
      track: track3,
      verificationPassed: true,
      mandateTier: 'M1_READ_AND_REPORT',
      hasAnomaly: false,
      artifacts: staged
    })
    expect(bypassDecision.bypass).toBe(true)
    expect(bypassDecision.primaryTokensUsed).toBe(0)
    expect(bypassDecision.deliverReceiptToOrigin).toBe(false)

    // Track 1 Owner Home Chat and Track 2 Connector Side Chat MUST deliver receipt + artifact card
    const track1 = classifySessionTrack({
      isOwnerHomeChat: true,
      hasExternalConversationLink: false
    })
    const track1Decision = evaluateZeroContextHostBypass({
      track: track1,
      verificationPassed: true,
      mandateTier: 'M2_REVERSIBLE_ROUTINE',
      hasAnomaly: false,
      artifacts: staged
    })
    expect(track1Decision.bypass).toBe(false)
    expect(track1Decision.deliverReceiptToOrigin).toBe(true)

    const track2 = classifySessionTrack({
      isOwnerHomeChat: false,
      hasExternalConversationLink: true
    })
    const track2Decision = evaluateZeroContextHostBypass({
      track: track2,
      verificationPassed: true,
      mandateTier: 'M1_READ_AND_REPORT',
      hasAnomaly: false,
      artifacts: staged
    })
    expect(track2Decision.bypass).toBe(false)
    expect(track2Decision.deliverReceiptToOrigin).toBe(true)

    // Execute Track 3 bypass against real SQLite orchestration DB
    const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
    try {
      const bypassExec = executeZeroContextHostBypass(db, {
        mandateTier: 'M1_READ_AND_REPORT',
        artifacts: staged
      })
      expect(bypassExec.primaryTokensUsed).toBe(0)
      expect(bypassExec.track1NoiseBytes).toBe(0)
      expect(bypassExec.casArtifactDigests).toEqual([artifact.sha256])
    } finally {
      db.close()
    }

    // Track 2 Side Chat routing via isConversationReport
    const workerSessionId = parseOrcaSessionAddress(
      'orca_session_id:33333333-3333-4333-8333-333333333333'
    )!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ExternalConversationLinkStore test fixture.
    const sideStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => ({}),
      setWorktreeMeta: () => {},
      getFolderWorkspaces: () => [
        {
          id: 'f1',
          folderPath: '/tmp/f1',
          externalConversations: [
            {
              source: 'slack',
              externalId: 'T1:C1:1700.1',
              sessionId: 'side-chat-1',
              agent: 'claude',
              paneKey: 'chat:side-chat-1',
              bot: { kind: 'bot', botId: 'primary' },
              createdAt: 1_700_000_000_000
            }
          ]
        }
      ],
      getWorkspaceRecord: () => undefined,
      setWorkspaceRecord: () => {}
    } as unknown as ExternalConversationLinkStore
    const route = resolveTrack2SideChatReplyRoute(sideStore, 'side-chat-1', {
      kind: 'agent',
      senders: [
        {
          party: {
            address: `orca_session_id:${workerSessionId}`,
            terminalHandle: null,
            orcaSessionId: workerSessionId
          },
          name: 'Worker',
          toConversation: true,
          relation: 'coordinator'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:side-chat-1',
        dispatchId: null,
        messages: []
      }
    })
    expect(route).toEqual({
      track: 'track2_connector_side',
      sideChatSessionId: 'side-chat-1',
      conversation: { source: 'slack', externalId: 'T1:C1:1700.1' },
      answersInExternalThread: true
    })
    // Live chatMailPlace delegates through resolveTrack2SideChatReplyRoute
    const place = chatMailPlace(sideStore, 'side-chat-1', {
      kind: 'agent',
      senders: [
        {
          party: {
            address: `orca_session_id:${workerSessionId}`,
            terminalHandle: null,
            orcaSessionId: workerSessionId
          },
          name: 'Worker',
          toConversation: true,
          relation: 'coordinator'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:side-chat-1',
        dispatchId: null,
        messages: []
      }
    })
    expect(place?.answersThere).toBe(true)

    // 60s sliding window coalescing
    const coalescer = new SlidingWindowMailCoalescer(ANOMALY_SUMMARY_COALESCE_WINDOW_MS)
    coalescer.add('primary', { id: 'a1', kind: 'anomaly', summary: 'Timeout 1', createdAt: 10_000 })
    coalescer.add('primary', { id: 'a2', kind: 'summary', summary: 'Digest 2', createdAt: 40_000 })
    expect(coalescer.flushReady('primary', 99_999)).toBeNull()
    const flushed = coalescer.flushReady('primary', 100_000)
    expect(flushed?.map((e) => e.id)).toEqual(['a1', 'a2'])
  })

  it('SRC-21 live PrimaryContextWaterlineScheduler drives serial /clear with shouldAbortIdleClear and disposes timers cleanly', async () => {
    const dir = makeTempDir('orca-w2b-waterline-sched-')
    const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
    try {
      const guard = new ContextWaterlineGuard()
      const baseNow = 2_000_000_000
      for (let i = 0; i < 25; i += 1) {
        guard.recordHumanInput('primary-home-1', `Owner check ${i}`, baseNow + i)
      }
      const rotatedCalls: string[] = []
      const commandCalls: { command: string; abortCheckResult: boolean }[] = []
      const scheduler = new PrimaryContextWaterlineScheduler({
        guard,
        getDb: () => db,
        isPrimarySession: (sid) => sid === 'primary-home-1',
        resolveCanonicalSessionId: (sid) => sid,
        onRotated: (_seed, childId) => rotatedCalls.push(childId),
        idleDelayMs: 60_000,
        getHost: () => ({
          deps: {
            store: {
              getRecord: (sid) =>
                sid === 'primary-home-1'
                  ? { provider: 'claude', lease: { runtimeFence: 7 } }
                  : undefined
            },
            agents: {
              capabilities: () => ({ compact: false })
            }
          },
          conversationCommand: async (_caller, params) => {
            const shouldAbort = params.shouldAbortIdleClear?.() ?? false
            commandCalls.push({ command: params.command, abortCheckResult: shouldAbort })
            if (shouldAbort) {
              return {
                ok: false,
                refusal: {
                  code: 'agent_session_operation_invalid',
                  message: 'aborted_by_wakeup'
                }
              }
            }
            return {
              ok: true,
              value: {
                command: 'clear',
                runtimeFence: 7,
                operationId: params.envelope.clientOperationId,
                callerKey: 'harness:context-waterline',
                phase: 'committed',
                state: 'completed'
              }
            }
          }
        })
      })

      scheduler.scheduleIdleCheck('primary-home-1')
      expect(scheduler.pendingCount()).toBe(1)

      const res = await scheduler.evaluateSession(
        'primary-home-1',
        baseNow + PRIMARY_IDLE_ROTATION_MS + 1_000
      )
      expect(res.rotated).toBe(true)
      expect(commandCalls).toEqual([{ command: 'clear', abortCheckResult: false }])
      expect(rotatedCalls).toEqual(['primary-home-1'])

      scheduler.dispose()
      expect(scheduler.pendingCount()).toBe(0)
      const afterDispose = await scheduler.evaluateSession('primary-home-1')
      expect(afterDispose).toEqual({ rotated: false, abortedReason: 'scheduler_disposed' })
    } finally {
      db.close()
    }
  })
})
