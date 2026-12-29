import { existsSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleStore } from '../../../../../bot-capabilities/bot-capability-bundle-store'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import type * as BotGroupRuntime from '../../../../../bots/bot-group-runtime'
import { releaseCrossBotDispatchLeaseOnSettlement } from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  acquireFencedResourceLease,
  escalateUnverifiableSla,
  getWatchdogLease,
  pauseForAuthChallenge
} from '../../../../../bots/execution-surface-provisioner'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { installHarnessRuntimeLifecycle } from '../../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { defineMethod, type RpcRequest } from '../../../core'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken
} from '../../../dispatch/caller-session-token-registry'
import { RpcDispatcher } from '../../../dispatcher'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { closeEndedHandoffs } from './bot-handoff-end'
import { botQuestionNotices } from './bot-question-notices'
import {
  dropUnreadBotRequests,
  noteBotRequestPost,
  settleBotRequestTurn
} from './bot-request-outcome'
import {
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail
} from './bot-recipient.test-fixture'
import type * as RecipientRouting from './recipient-routing'

const THIRD_SESSION = 'f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1'

vi.mock('../../../../../bots/bot-group-runtime', async (original) => {
  const actual = await original<typeof BotGroupRuntime>()
  return {
    ...actual,
    runtimeBotGroups: () => ({
      peerScope: vi.fn(),
      assertPeerScope: () => {},
      noteMailed: () => {},
      store: { memberOf: () => null }
    })
  }
})
vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock('../../../../../bots/bot-chat-session', async () => {
  const fixture = await import('./bot-recipient.test-fixture')
  return {
    ...fixture.botChatSessionMock,
    requireStructuredHost: async () => {
      const base = await fixture.botChatSessionMock.requireStructuredHost()
      return {
        ...base,
        journalReads: async (sessionId: string) => {
          const baseReads = await base.journalReads(sessionId)
          const items = fixture.journals[sessionId] ?? []
          return {
            ...baseReads,
            turnAttribution: async () => ({ messages: items }),
            input: async () => ({
              kind: 'batch' as const,
              results: [
                {
                  kind: 'newest-turn' as const,
                  turn: { turnId: 'turn-handoff-1', state: 'completed' }
                },
                { kind: 'pending-submissions' as const, submissions: [] }
              ]
            })
          }
        }
      }
    }
  }
})
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

async function seedDocsBundle(
  mail: ReturnType<typeof setupBotMail>,
  options: { writablePaths?: string[]; exclusiveResources?: string[] }
): Promise<void> {
  const store = new BotCapabilityBundleStore(mail.db)
  const bundle: BotCapabilityBundle = {
    schemaVersion: 3,
    botId: 'docs',
    routingCard: {
      summary: 'Docs specialist',
      accepts: ['docs'],
      excludes: [],
      slaTier: 'routine_ops'
    },
    toolkit: {
      cliMode: 'allowlist_hooked',
      authorizedCliCommands: [],
      relayMcpServers: [],
      vaultSkillIds: []
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: options.writablePaths ?? [],
      worktreeRepos: [],
      exclusiveResources: options.exclusiveResources ?? [],
      secretGrants: [],
      orcaBrowserProfiles: []
    },
    policyAndProbes: {
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: []
    }
  }
  const proposed = await store.proposeCapabilityBundle({ bundle })
  mail.db.db
    .prepare(
      `UPDATE security_approval_requests
       SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
       WHERE approval_id = ?`
    )
    .run(Date.now(), proposed.approvalId)
  await store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
}

function seedHostWithTurn(activeTurns: ReadonlyMap<string, string | null>): void {
  const records = new Map(
    [RANGER_THREAD, RANGER_CHAT, DOCS_CHAT, DOCS_THREAD, DOCS_REQUEST, THIRD_SESSION].map((id) => [
      id,
      botChat('Chat', id).record
    ])
  )
  const host = {
    hasSession: (id: string) => records.has(id),
    publishBackgroundTasks: () => {},
    publishedWork: (id: string) => {
      const turnId = activeTurns.get(id) ?? null
      return turnId ? { activeTurn: { turnId } } : { activeTurn: null }
    },
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()]
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these host methods.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

async function verifiedExclusiveReply(
  mail: ReturnType<typeof setupBotMail>,
  tempDirs: string[],
  input: { sessionId: string; id: string; resourceKey: string; summary: string }
): Promise<void> {
  const dir = await fsp.mkdtemp(join(tmpdir(), 'orca-reply-audit-'))
  tempDirs.push(dir)
  const auditPath = join(dir, 'audit.json')
  await fsp.writeFile(
    auditPath,
    JSON.stringify({ resourceKey: input.resourceKey, action: 'completed', status: 'ok' }),
    'utf8'
  )
  const body = [
    input.summary,
    '```json',
    JSON.stringify({ resourceKey: input.resourceKey, action: 'completed', status: 'ok' }),
    '```'
  ].join('\n')
  await mail.reply(input.sessionId, {
    id: input.id,
    body,
    artifacts: [{ path: auditPath }]
  })
}
function createGuardedRpcDispatcher(mail: ReturnType<typeof setupBotMail>): RpcDispatcher {
  return new RpcDispatcher({
    runtime: mail.runtime,
    methods: [
      defineMethod({
        name: 'files.write',
        permission: 'workspace',
        share: 'not-shared',
        params: z.object({
          sessionId: z.string(),
          resourceKey: z.string().optional()
        }),
        handler: (params) => ({ ok: true as const, sessionId: params.sessionId })
      })
    ]
  })
}

async function dispatchGuardedWrite(
  dispatcher: RpcDispatcher,
  input: { sessionId: string; callerToken: string; resourceKey?: string }
) {
  const request: RpcRequest = {
    id: `req-${Math.random().toString(36).slice(2)}`,
    authToken: 'test-auth-token',
    method: 'files.write',
    params: {
      sessionId: input.sessionId,
      ...(input.resourceKey ? { resourceKey: input.resourceKey } : {})
    },
    sessionCallerToken: input.callerToken
  }
  return dispatcher.dispatch(request, { caller: LOCAL_CLI_RPC_CALLER })
}

describe('primary bot follow-up watchdog lease closure (B-01) and dual-lease queueing (B-02)', () => {
  const harness = createOrchestrationRpcHarness()
  const baseSessions = { ranger: [...sessionsOf.ranger!], docs: [...sessionsOf.docs!] }
  const tempDirs: string[] = []
  const disposers: (() => void)[] = []
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    mail.bots[1]!.chatSessionId = DOCS_CHAT
    mail.bots.push(makeTestBot({ id: 'ops', name: 'Ops', chatSessionId: THIRD_SESSION }))
    sessionsOf.ranger = [...baseSessions.ranger]
    sessionsOf.docs = [...baseSessions.docs]
    sessionsOf.ops = [THIRD_SESSION]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readRuntimePrimaryBotId reads primaryBotId only.
    const primaryUiState = { primaryBotId: 'ranger' } as ReturnType<typeof mail.runtime.getUIState>
    vi.spyOn(mail.runtime, 'getUIState').mockReturnValue(primaryUiState)
    seedHostWithTurn(new Map())
  })

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      dispose()
    }
    Object.assign(sessionsOf, baseSessions)
    delete sessionsOf.ops
    clearSessionCallerTokenRegistry()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('releases watchdog lease, cancels SLA timer, cleans .orca-staging, and frees surface_lock_key when --type handoff finishes without reply (B-01)', async () => {
    const writableRoot = await fsp.mkdtemp(join(tmpdir(), 'orca-b01-handoff-'))
    tempDirs.push(writableRoot)
    await seedDocsBundle(mail, {
      writablePaths: [writableRoot],
      exclusiveResources: ['resource:docs-handoff-lock']
    })
    const lifecycle = installHarnessRuntimeLifecycle(mail.db, { mountToolRelay: false })
    disposers.push(lifecycle.dispose)

    // Initial delegation creates the delegated chat and resolves on reply.
    const initial = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Initial question',
      body: 'Check docs'
    })
    await verifiedExclusiveReply(mail, tempDirs, {
      sessionId: DOCS_REQUEST,
      id: initial.message.id,
      resourceKey: 'resource:docs-handoff-lock',
      summary: 'Initial check done'
    })
    expect(getWatchdogLease(mail.db, initial.message.id)?.state).toBe('resolved')

    // Primary bot follows up with --type handoff (no reply expected when work ends).
    const handoff = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: DOCS_REQUEST,
      type: 'handoff',
      subject: 'Take ownership of docs refresh',
      body: 'Update README directly'
    })
    const handoffId = handoff.message.id
    const stagingDir = join(writableRoot, '.orca-staging', handoffId)
    expect(getWatchdogLease(mail.db, handoffId)?.state).toBe('active')
    expect(existsSync(stagingDir)).toBe(true)

    // Simulate Docs reading the handoff and ending its turn cleanly without calling orchestration.reply.
    journals[DOCS_REQUEST] = [
      message('turn-handoff-1', {
        from: {
          orchestration: {
            message: 'mail-notice',
            messages: [{ messageId: handoffId, from: `orca_session_id:${RANGER_THREAD}` }]
          }
        }
      })
    ]
    await settleBotRequestTurn(mail.runtime, DOCS_REQUEST, 'turn-handoff-1', { outcome: 'success' })

    expect(getWatchdogLease(mail.db, handoffId)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(handoffId)).toBe(false)
    expect(existsSync(stagingDir)).toBe(false)

    // Exclusive lock is immediately acquirable by another session after handoff completion.
    const nextLease = acquireFencedResourceLease(mail.db, {
      askId: 'ask_after_handoff_end',
      targetBot: 'ops',
      targetChatId: `orca_session_id:${THIRD_SESSION}`,
      orcaSessionId: THIRD_SESSION,
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:docs-handoff-lock'],
      slaTier: 'light'
    })
    expect(nextLease.state).toBe('active')

    // Idempotent second settlement call has no side effects.
    const second = await releaseCrossBotDispatchLeaseOnSettlement(mail.db, handoffId)
    expect(second.released).toBe(false)
    expect(second.timerCancelled).toBe(false)
  })

  it('releases watchdog leases on closeEndedHandoffs, dropped, unanswered, and posted exits (B-01)', async () => {
    const writableRoot = await fsp.mkdtemp(join(tmpdir(), 'orca-b01-exits-'))
    tempDirs.push(writableRoot)
    await seedDocsBundle(mail, {
      writablePaths: [writableRoot],
      exclusiveResources: ['resource:docs-exit-lock']
    })
    const lifecycle = installHarnessRuntimeLifecycle(mail.db, { mountToolRelay: false })
    disposers.push(lifecycle.dispose)

    // 1) dropped (unread question dropped when bot deleted/paused)
    const droppedQ = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Dropped unread question',
      body: 'Will be dropped'
    })
    const droppedStaging = join(writableRoot, '.orca-staging', droppedQ.message.id)
    expect(getWatchdogLease(mail.db, droppedQ.message.id)?.state).toBe('active')
    expect(existsSync(droppedStaging)).toBe(true)
    await dropUnreadBotRequests(mail.runtime, 'docs', 'deleted', DOCS_REQUEST)
    expect(getWatchdogLease(mail.db, droppedQ.message.id)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(droppedQ.message.id)).toBe(false)
    expect(existsSync(droppedStaging)).toBe(false)

    // 2) posted (bot posts answer directly into originating Slack thread via noteBotRequestPost)
    journals[RANGER_THREAD] = [
      message('slack-origin', {
        origin: 'connector',
        asker: {
          source: 'slack',
          userId: 'U_OWNER',
          name: 'Owner',
          role: 'owner',
          place: { kind: 'public_channel', id: 'C1' }
        }
      })
    ]
    const postedH = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: DOCS_REQUEST,
      type: 'handoff',
      subject: 'Reply in Slack thread',
      body: 'Post update directly'
    })
    const postedStaging = join(writableRoot, '.orca-staging', postedH.message.id)
    expect(getWatchdogLease(mail.db, postedH.message.id)?.state).toBe('active')
    expect(existsSync(postedStaging)).toBe(true)
    journals[DOCS_REQUEST] = [
      message('turn-posted', {
        from: {
          orchestration: {
            message: 'mail-notice',
            messages: [{ messageId: postedH.message.id, from: `orca_session_id:${RANGER_THREAD}` }]
          }
        }
      })
    ]
    await noteBotRequestPost(mail.runtime, DOCS_REQUEST, 'slack:T1:C1:1712.1:UBOT:999')
    mail.db.markAsRead([postedH.message.id], { kind: 'orca' })
    expect(mail.db.getBotRequestOutcome(postedH.message.id)).toBe('posted')
    expect(getWatchdogLease(mail.db, postedH.message.id)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(postedH.message.id)).toBe(false)
    expect(existsSync(postedStaging)).toBe(false)

    // 3) closeEndedHandoffs releases any still-active lease on an answered/posted handoff cleanly
    const activeAfterAnswer = acquireFencedResourceLease(mail.db, {
      askId: 'ask_handoff_closed_direct',
      targetBot: 'docs',
      targetChatId: `orca_session_id:${DOCS_REQUEST}`,
      orcaSessionId: DOCS_REQUEST,
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:docs-exit-lock'],
      slaTier: 'light'
    })
    mail.db.insertMessage({
      id: activeAfterAnswer.askId,
      from: `orca_session_id:${RANGER_THREAD}`,
      to: `orca_session_id:${DOCS_REQUEST}`,
      subject: 'Answered handoff',
      body: 'Do follow-up work',
      type: 'handoff'
    })
    mail.db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, 'root-close-end', 'ranger', 'docs', 'handoff', 1, ?)`
      )
      .run(
        activeAfterAnswer.askId,
        JSON.stringify({ purpose: 'handoff', fromBotId: 'ranger', toBotId: 'docs' })
      )
    mail.db.recordBotAnswer(activeAfterAnswer.askId)
    await closeEndedHandoffs(mail.db, 'docs', {
      sessionId: DOCS_REQUEST,
      turnId: 'turn-final',
      reads: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeEndedHandoffs issues a single batch input read returning newest-turn and pending-submissions.
        input: (async () => ({
          kind: 'batch',
          results: [
            { kind: 'newest-turn', turn: { turnId: 'turn-final', state: 'completed' } },
            { kind: 'pending-submissions', submissions: [] }
          ]
        })) as Parameters<typeof closeEndedHandoffs>[2]['reads']['input']
      },
      requestIds: [activeAfterAnswer.askId],
      turnMailIds: new Set([activeAfterAnswer.askId]),
      inheritsRuns: false
    })
    expect(getWatchdogLease(mail.db, activeAfterAnswer.askId)?.state).toBe('resolved')

    // 4) unanswered question settled by question reconciler (botQuestionNotices) releases lease
    journals[RANGER_THREAD] = []
    const unansweredQ = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: DOCS_REQUEST,
      type: 'question',
      subject: 'Unanswered question',
      body: 'Turn stops without replying'
    })
    expect(getWatchdogLease(mail.db, unansweredQ.message.id)?.state).toBe('active')
    const writer = await botQuestionNotices(mail.runtime, `session:${DOCS_REQUEST}`, [
      unansweredQ.message.id
    ])
    expect(
      writer({ messageId: unansweredQ.message.id, taker: `session:${DOCS_REQUEST}`, kind: 'bot' })
    ).toBe('told')
    expect(getWatchdogLease(mail.db, unansweredQ.message.id)?.state).toBe('resolved')
    expect(lifecycle.watchdog.cancelSlaTimer(unansweredQ.message.id)).toBe(false)
  })

  it('queues same-session follow-up without surface_lock_conflict, hands over lock atomically on reply, passes real RpcDispatcher without askId, and enforces cross-session & 2FA locks (B-02)', async () => {
    await seedDocsBundle(mail, { exclusiveResources: ['resource:docs-exclusive-1'] })
    const dispatcher = createGuardedRpcDispatcher(mail)
    const nowSpy = vi.spyOn(Date, 'now')

    // t = 1000: Initial delegation msg_1 acquires exclusive resource on DOCS_REQUEST.
    nowSpy.mockReturnValue(1000)
    const msg1 = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Turn 1 work',
      body: 'Initial task'
    })
    expect(getWatchdogLease(mail.db, msg1.message.id)).toMatchObject({
      state: 'active',
      surfaceLockKey: 'resource:docs-exclusive-1',
      updatedAt: 1000
    })

    // Issue a real session-level caller token (no askId!) as runtime launches do.
    const issued = issueSessionCallerToken({
      orcaSessionId: DOCS_REQUEST,
      processIncarnation: 'inc-docs-1',
      botId: 'docs'
    })
    seedHostWithTurn(new Map([[DOCS_REQUEST, 'turn-1']]))

    // t = 2000: Primary bot queues follow-up msg_2 to the SAME working delegated session.
    nowSpy.mockReturnValue(2000)
    const msg2 = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: DOCS_REQUEST,
      type: 'question',
      delivery: 'queue',
      subject: 'Turn 2 queued follow-up',
      body: 'Follow-up task'
    })
    expect(getWatchdogLease(mail.db, msg2.message.id)).toMatchObject({
      state: 'active',
      boundProcessIncarnation: 'inc-docs-1',
      boundTurnId: null,
      updatedAt: 2000
    })

    // Cross-session exclusion remains strictly enforced while msg_1 + msg_2 own the resource.
    expect(() =>
      acquireFencedResourceLease(mail.db, {
        askId: 'ask_third_session_blocked_1',
        targetBot: 'docs',
        targetChatId: `orca_session_id:${THIRD_SESSION}`,
        orcaSessionId: THIRD_SESSION,
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:docs-exclusive-1'],
        slaTier: 'light',
        now: 2100
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))

    // Turn 1 guarded RPC through real RpcDispatcher (no askId) succeeds with the exclusive lock.
    const turn1Res = await dispatchGuardedWrite(dispatcher, {
      sessionId: DOCS_REQUEST,
      callerToken: issued.token,
      resourceKey: 'resource:docs-exclusive-1'
    })
    expect(turn1Res.ok).toBe(true)

    // t = 3000: Turn 1 finishes msg_1 via orchestration.reply -> msg_1 becomes resolved (updated_at = 3000 > 2000).
    // Lock transfers atomically to queued msg_2 with zero gap for third sessions.
    nowSpy.mockReturnValue(3000)
    await verifiedExclusiveReply(mail, tempDirs, {
      sessionId: DOCS_REQUEST,
      id: msg1.message.id,
      resourceKey: 'resource:docs-exclusive-1',
      summary: 'Turn 1 completed'
    })
    const msg1Resolved = getWatchdogLease(mail.db, msg1.message.id)
    const msg2Promoted = getWatchdogLease(mail.db, msg2.message.id)
    expect(msg1Resolved).toMatchObject({
      state: 'resolved',
      updatedAt: 3000
    })
    expect(msg2Promoted).toMatchObject({
      state: 'active',
      surfaceLockKey: 'resource:docs-exclusive-1',
      updatedAt: 3000
    })
    expect(msg2Promoted!.leaseEpoch).toBeGreaterThan(msg1Resolved!.leaseEpoch)

    // Third session is STILL blocked while msg_2 holds the handed-over lock.
    expect(() =>
      acquireFencedResourceLease(mail.db, {
        askId: 'ask_third_session_blocked_2',
        targetBot: 'docs',
        targetChatId: `orca_session_id:${THIRD_SESSION}`,
        orcaSessionId: THIRD_SESSION,
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:docs-exclusive-1'],
        slaTier: 'light',
        now: 3100
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))

    // t = 3500: Turn 2 processes msg_2 and calls guarded RPC through real RpcDispatcher (NO askId!).
    // findActiveLeaseForSession skips newer-updated_at resolved msg_1 and selects active msg_2.
    nowSpy.mockReturnValue(3500)
    seedHostWithTurn(new Map([[DOCS_REQUEST, 'turn-2']]))
    const turn2Res = await dispatchGuardedWrite(dispatcher, {
      sessionId: DOCS_REQUEST,
      callerToken: issued.token,
      resourceKey: 'resource:docs-exclusive-1'
    })
    expect(turn2Res.ok).toBe(true)

    // t = 4000: Turn 2 finishes msg_2 via orchestration.reply -> surface_lock_key is fully released.
    nowSpy.mockReturnValue(4000)
    await verifiedExclusiveReply(mail, tempDirs, {
      sessionId: DOCS_REQUEST,
      id: msg2.message.id,
      resourceKey: 'resource:docs-exclusive-1',
      summary: 'Turn 2 completed'
    })
    expect(getWatchdogLease(mail.db, msg2.message.id)?.state).toBe('resolved')

    // Multi-stage reply compatibility: after clean resolution, session token without askId can still
    // run non-exclusive RPCs (e.g. second final reply) without false stale_fencing_token, while
    // exclusive resource claims remain denied (resource_not_leased).
    const postResolveNonExclusive = await dispatchGuardedWrite(dispatcher, {
      sessionId: DOCS_REQUEST,
      callerToken: issued.token
    })
    expect(postResolveNonExclusive.ok).toBe(true)
    const postResolveExclusive = await dispatchGuardedWrite(dispatcher, {
      sessionId: DOCS_REQUEST,
      callerToken: issued.token,
      resourceKey: 'resource:docs-exclusive-1'
    })
    expect(postResolveExclusive.ok).toBe(false)
    if (!postResolveExclusive.ok) {
      expect(postResolveExclusive.error.message).toMatch(/not leased by this dispatch/i)
    }

    // Third session can now acquire the released exclusive lock cleanly.
    const thirdLease = acquireFencedResourceLease(mail.db, {
      askId: 'ask_third_session_acquired',
      targetBot: 'docs',
      targetChatId: `orca_session_id:${THIRD_SESSION}`,
      orcaSessionId: THIRD_SESSION,
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['resource:docs-exclusive-1'],
      slaTier: 'light',
      now: 4500
    })
    expect(thirdLease.state).toBe('active')
    expect(thirdLease.surfaceLockKey).toBe('resource:docs-exclusive-1')
  })

  it('blocks same-session queueing under paused_auth_challenge (2FA freeze) and prioritizes blocking states over active leases in RpcDispatcher (B-02)', async () => {
    await seedDocsBundle(mail, { exclusiveResources: ['resource:docs-2fa-lock'] })
    const dispatcher = createGuardedRpcDispatcher(mail)

    const msg1 = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Auth-gated work',
      body: 'Login required'
    })
    const issued = issueSessionCallerToken({
      orcaSessionId: DOCS_REQUEST,
      processIncarnation: 'inc-2fa',
      botId: 'docs'
    })
    // Queue a side active lease BEFORE 2FA freeze so both rows exist on the session.
    acquireFencedResourceLease(mail.db, {
      askId: 'ask_side_active_1',
      targetBot: 'docs',
      targetChatId: `orca_session_id:${DOCS_REQUEST}`,
      orcaSessionId: DOCS_REQUEST,
      boundProcessIncarnation: 'inc-2fa',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1500
    })
    pauseForAuthChallenge(mail.db, msg1.message.id, 2000)

    // Queued follow-up on the SAME session MUST still be rejected while frozen by 2FA (exclusive & non-exclusive).
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: DOCS_REQUEST,
        type: 'question',
        delivery: 'queue',
        subject: 'Follow-up during 2FA freeze',
        body: 'Must not bypass 2FA'
      })
    ).rejects.toMatchObject({ code: 'surface_lock_conflict' })
    expect(() =>
      acquireFencedResourceLease(mail.db, {
        askId: 'ask_side_after_2fa',
        targetBot: 'docs',
        targetChatId: `orca_session_id:${DOCS_REQUEST}`,
        orcaSessionId: DOCS_REQUEST,
        boundProcessIncarnation: 'inc-2fa',
        primarySurfaceKind: 'chat_only',
        slaTier: 'light',
        now: 3000
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))

    // Even when a pre-queued active non-exclusive lease exists on the session, paused_auth_challenge wins Priority 0.
    const frozenRes = await dispatchGuardedWrite(dispatcher, {
      sessionId: DOCS_REQUEST,
      callerToken: issued.token
    })
    expect(frozenRes.ok).toBe(false)
    if (!frozenRes.ok) {
      expect(frozenRes.error.message).toMatch(/paused_auth_challenge.*fenced/i)
    }

    // Escalated lease blocks new admission (B-R3-03) and still takes Priority 0 over a pre-queued active lease.
    const escToken = issueSessionCallerToken({
      orcaSessionId: THIRD_SESSION,
      processIncarnation: 'inc-esc',
      botId: 'ops'
    })
    acquireFencedResourceLease(mail.db, {
      askId: 'ask_esc_1',
      targetBot: 'ops',
      targetChatId: `orca_session_id:${THIRD_SESSION}`,
      orcaSessionId: THIRD_SESSION,
      boundProcessIncarnation: 'inc-esc',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1000
    })
    acquireFencedResourceLease(mail.db, {
      askId: 'ask_esc_pre_queued_active',
      targetBot: 'ops',
      targetChatId: `orca_session_id:${THIRD_SESSION}`,
      orcaSessionId: THIRD_SESSION,
      boundProcessIncarnation: 'inc-esc',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1200
    })
    escalateUnverifiableSla(mail.db, 'ask_esc_1', 1500)
    expect(() =>
      acquireFencedResourceLease(mail.db, {
        askId: 'ask_esc_newer_active',
        targetBot: 'ops',
        targetChatId: `orca_session_id:${THIRD_SESSION}`,
        orcaSessionId: THIRD_SESSION,
        boundProcessIncarnation: 'inc-esc',
        primarySurfaceKind: 'chat_only',
        slaTier: 'light',
        now: 2500
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))
    const escRes = await dispatchGuardedWrite(dispatcher, {
      sessionId: THIRD_SESSION,
      callerToken: escToken.token
    })
    expect(escRes.ok).toBe(false)
    if (!escRes.ok) {
      expect(escRes.error.message).toMatch(/escalated.*fenced/i)
    }

    // Expired lease blocks new admission (B-R3-03) and still takes Priority 0 over an active row on the session.
    const expToken = issueSessionCallerToken({
      orcaSessionId: DOCS_THREAD,
      processIncarnation: 'inc-exp',
      botId: 'docs'
    })
    acquireFencedResourceLease(mail.db, {
      askId: 'ask_exp_1',
      targetBot: 'docs',
      targetChatId: `orca_session_id:${DOCS_THREAD}`,
      orcaSessionId: DOCS_THREAD,
      boundProcessIncarnation: 'inc-exp',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1000
    })
    acquireFencedResourceLease(mail.db, {
      askId: 'ask_exp_pre_queued_active',
      targetBot: 'docs',
      targetChatId: `orca_session_id:${DOCS_THREAD}`,
      orcaSessionId: DOCS_THREAD,
      boundProcessIncarnation: 'inc-exp',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light',
      now: 1200
    })
    mail.db.db
      .prepare(
        `UPDATE cross_bot_watchdog_leases SET state = 'expired', updated_at = 1500 WHERE ask_id = 'ask_exp_1'`
      )
      .run()
    expect(() =>
      acquireFencedResourceLease(mail.db, {
        askId: 'ask_exp_newer_active',
        targetBot: 'docs',
        targetChatId: `orca_session_id:${DOCS_THREAD}`,
        orcaSessionId: DOCS_THREAD,
        boundProcessIncarnation: 'inc-exp',
        primarySurfaceKind: 'chat_only',
        slaTier: 'light',
        now: 2500
      })
    ).toThrowError(expect.objectContaining({ code: 'surface_lock_conflict' }))
    const expRes = await dispatchGuardedWrite(dispatcher, {
      sessionId: DOCS_THREAD,
      callerToken: expToken.token
    })
    expect(expRes.ok).toBe(false)
    if (!expRes.ok) {
      expect(expRes.error.message).toMatch(/expired.*fenced/i)
    }
  })
})
