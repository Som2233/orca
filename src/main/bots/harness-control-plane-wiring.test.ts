import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { assertCrossBotDepthOne } from '../runtime/orchestration/db/dispatch-depth'
import { recordOrchestrationHandBack } from '../runtime/orchestration/db/messages/helper-mailbox-hand-back'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { LazyRpcMethodLoader } from '../runtime/rpc/lazy-rpc-method-group'
import { DEFAULT_LAZY_RPC_METHOD_GROUPS } from '../runtime/rpc/methods/lazy-rpc-method-groups'
import { executeOrchestrationHandBack } from '../runtime/rpc/methods/orchestration/messaging/handback-method'
import { BotItemsStore } from './bot-items-store'
import { botRulesBlock, botSessionPreamble } from './bot-preamble'
import { botLaunchedTurnRules, resolvedBotTurnRules } from './bot-turn-rules-update'
import { ExecutionSurfaceProvisioner } from './execution-surface-provisioner'

describe('Harness P1 main wiring: bot items, preamble, Depth-1 & handback (SRC-09, 12, 13)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('stores and filters optional programId and scopeKey on BotItemsStore (SRC-09)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-items-prog-'))
    dirs.push(dir)
    const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    try {
      const actor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
      const first = store.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: 'Program item',
          status: 'working',
          links: [],
          programId: 'prog-1',
          scopeKey: 'acct-1'
        },
        actor
      )
      store.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: 'Other item',
          status: 'working',
          links: [],
          programId: 'prog-2',
          scopeKey: 'acct-2'
        },
        actor
      )

      const fetched = store.get(first.uid)
      expect(fetched?.programId).toBe('prog-1')
      expect(fetched?.scopeKey).toBe('acct-1')

      const byProgram = store.list({
        botId: 'bot-1',
        statuses: ['working'],
        programId: 'prog-1',
        limit: 10
      })
      expect(byProgram.items.map((item) => item.uid)).toEqual([first.uid])

      const byScope = store.list({
        botId: 'bot-1',
        statuses: ['working'],
        scopeKey: 'acct-1',
        limit: 10
      })
      expect(byScope.items.map((item) => item.uid)).toEqual([first.uid])
    } finally {
      store.dispose()
    }
  })

  it('trims bot preamble by primary/worker role and cliMode=none (SRC-09)', () => {
    const primaryBlock = botRulesBlock('claude', null, undefined, 'orca', {
      isPrimary: true
    })
    expect(primaryBlock).toContain('OutboxSendIntent')
    expect(primaryBlock).not.toContain('Slack is always you, the bot: `orca slack`')
    expect(primaryBlock).not.toContain('Everything else is work, done as your owner')

    const workerNoShellBlock = botRulesBlock('codex', null, undefined, 'orca', {
      isPrimary: false,
      cliMode: 'none'
    })
    expect(workerNoShellBlock).toContain('Depth-1 worker boundary')
    expect(workerNoShellBlock).not.toContain('**Delegate code work to workers:**')
    expect(workerNoShellBlock).not.toContain('Cross-bot: check `orca bot list`')
    expect(workerNoShellBlock).toContain('orca-harness-mcp')
    expect(workerNoShellBlock).not.toContain('On Windows, if a sandboxed shell reports')
  })

  it('wires harness trimming through live botSessionPreamble and resolvedBotTurnRules (B-06)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-preamble-live-'))
    dirs.push(dir)
    await writeFile(join(dir, 'SOUL.md'), '# Worker Soul', 'utf8')
    await writeFile(join(dir, 'MEMORY.md'), '', 'utf8')
    const bot = {
      id: 'worker-1',
      name: 'WorkerOne',
      agent: 'codex' as const,
      folderWorkspaceId: 'folder-worker-1'
    }
    const preamble = await botSessionPreamble([bot], {
      workspaceId: folderWorkspaceKey('folder-worker-1'),
      launchDirectory: dir,
      harness: { isPrimary: false, cliMode: 'none' }
    })
    expect(preamble).toContain('Depth-1 worker boundary')
    expect(preamble).toContain('orca-harness-mcp')
    expect(preamble).not.toContain('**Delegate code work to workers:**')

    const launched = botLaunchedTurnRules({
      block: 'initial',
      agent: 'claude',
      name: 'PrimaryOne',
      delivered: true,
      recorded: null,
      rebuilt: false
    })
    const refreshed = resolvedBotTurnRules(launched, 'primary-1', bot, undefined, () => ({
      isPrimary: true,
      cliMode: 'none'
    }))
    expect(refreshed.block).toContain('OutboxSendIntent')
    expect(refreshed.block).toContain('orca-harness-mcp')
    expect(refreshed.block).not.toContain('Slack is always you, the bot: `orca slack`')
  })

  it('registers program.propose and every Wave 1A RPC method in DEFAULT_LAZY_RPC_METHOD_GROUPS (B-02)', async () => {
    const loader = new LazyRpcMethodLoader([], DEFAULT_LAZY_RPC_METHOD_GROUPS)
    for (const methodName of [
      'program.propose',
      'bots.capabilities.show',
      'bots.capabilities.propose',
      'orchestration.handback'
    ]) {
      expect(
        DEFAULT_LAZY_RPC_METHOD_GROUPS.some((group) => group.matches(methodName)),
        `${methodName} must match a lazy group`
      ).toBe(true)
      const loaded = await loader.loadMethod(methodName)
      expect(loaded, `${methodName} must resolve from a fresh lazy loader`).not.toBeNull()
    }

    for (const group of DEFAULT_LAZY_RPC_METHOD_GROUPS) {
      const exportedMethods = await group.load()
      for (const method of exportedMethods) {
        expect(
          group.matches(method.name),
          `Exported method ${method.name} does not match its lazy group predicate`
        ).toBe(true)
      }
    }
  })

  it('enforces Orca-layer Depth-1 via isBotPrimary, checks fromWorker before self-bot bypass, and distinguishes policy refusal codes (SRC-12, m-01)', () => {
    const catchCode = (fn: () => void): { code: string; message: string } => {
      try {
        fn()
      } catch (error) {
        if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
          return { code: error.code, message: error.message }
        }
        throw error
      }
      throw new Error('Expected function to throw OrchestrationError')
    }

    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'worker-bot' },
          targetBotId: 'other-bot',
          type: 'question',
          newChat: true
        })
      )
    ).toMatchObject({ code: 'depth_cap_exceeded', message: expect.stringMatching(/Depth-1/i) })

    // m-01: a worker calling sendToBot targeting its own creator bot cannot bypass Depth-1
    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'primary-bot' },
          targetBotId: 'primary-bot',
          type: 'question',
          newChat: true,
          fromWorker: true
        })
      )
    ).toMatchObject({ code: 'depth_cap_exceeded', message: expect.stringMatching(/Depth-1/i) })

    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'primary-bot' },
          targetBotId: 'worker-bot',
          type: 'handoff',
          newChat: true
        })
      )
    ).toMatchObject({
      code: 'invalid_delegation_type',
      message: expect.stringMatching(/--chat new requires --type question/i)
    })

    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'primary-bot' },
          targetBotId: 'worker-bot',
          type: 'question',
          newChat: false
        })
      )
    ).toMatchObject({
      code: 'primary_delegation_policy',
      message: expect.stringMatching(/--chat new.*--chat <id>/i)
    })

    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'primary-bot' },
          targetBotId: 'worker-bot',
          type: 'question',
          newChat: false,
          targetChatId: 'chat-unowned',
          ownedByPrimaryDelegator: false
        })
      )
    ).toMatchObject({ code: 'chat_not_owned_by_delegator' })

    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'primary-bot' },
          targetBotId: 'worker-bot',
          type: 'handoff',
          newChat: false,
          targetChatId: 'chat-home',
          ownedByPrimaryDelegator: false,
          targetIsHomeChat: true
        })
      )
    ).toMatchObject({
      code: 'chat_not_owned_by_delegator',
      message: expect.stringMatching(/Home Chat/i)
    })

    expect(
      catchCode(() =>
        assertCrossBotDepthOne({
          primaryBotId: 'primary-bot',
          senderBot: { id: 'primary-bot' },
          targetBotId: 'worker-bot',
          type: 'status',
          newChat: false,
          targetChatId: 'chat-owned',
          ownedByPrimaryDelegator: true
        })
      )
    ).toMatchObject({ code: 'invalid_delegation_type' })

    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: 'primary-bot',
        senderBot: { id: 'primary-bot' },
        targetBotId: 'worker-bot',
        type: 'question',
        newChat: true
      })
    ).not.toThrow()

    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: 'primary-bot',
        senderBot: { id: 'primary-bot' },
        targetBotId: 'worker-bot',
        type: 'question',
        newChat: false,
        targetChatId: 'chat-owned',
        ownedByPrimaryDelegator: true
      })
    ).not.toThrow()

    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: 'primary-bot',
        senderBot: { id: 'primary-bot' },
        targetBotId: 'worker-bot',
        type: 'handoff',
        newChat: false,
        targetChatId: 'chat-owned',
        ownedByPrimaryDelegator: true
      })
    ).not.toThrow()

    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: null,
        senderBot: { id: 'worker-bot' },
        targetBotId: 'other-bot',
        type: 'handoff',
        newChat: false
      })
    ).not.toThrow()
  })

  it('exempts auth_challenge from reassignment_count escalation and wakes coordinator mailbox on handback (SRC-13, M-04)', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'handback test',
        coordinatorHandle: 'orca_session_id:coord_1',
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: null
      })
      const task = db.createTask({ runId: run.id, spec: 'check account' })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'worker-1',
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const askMsg = db.insertMessage({
        id: 'ask_hb_1',
        from: 'orca_session_id:coord_1',
        to: 'orca_session_id:worker_chat_1',
        subject: 'Check account',
        body: 'Verify quota',
        type: 'question',
        runId: run.id
      })
      db.db
        .prepare(
          `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
           VALUES (?, ?, ?, 'worker-1', 'pending')`
        )
        .run(askMsg.id, run.id, dispatch.id)

      const provisioner = new ExecutionSurfaceProvisioner(db)
      provisioner.acquireLease({
        askId: askMsg.id,
        dispatchId: dispatch.id,
        targetBot: 'worker-ops',
        targetChatId: 'orca_session_id:worker_chat_1',
        boundTurnId: 'turn_1',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:acct-9'],
        slaTier: 'routine_ops',
        now: 1000
      })

      // Repeated auth_challenge handbacks NEVER increment reassignment_count or trip escalation
      // and wake the coordinator immediately via runtime.notifyMessageArrived.
      const wakeups: { to: string; type: string }[] = []
      const firstAuth = await executeOrchestrationHandBack(
        {
          getOrchestrationDb: () => db,
          notifyMessageArrived: (to, type) => {
            wakeups.push({ to, type })
          }
        },
        {
          id: askMsg.id,
          reason: 'auth_challenge',
          note: '2FA prompt shown'
        }
      )
      expect(wakeups).toEqual([{ to: `run:${run.id}`, type: 'escalation' }])
      expect(firstAuth).toMatchObject({
        askId: askMsg.id,
        reason: 'auth_challenge',
        taskId: task.id,
        reassignmentCount: 0,
        escalated: false,
        leasePaused: true,
        leaseEpoch: 2,
        surfaceLockKey: 'resource:acct-9',
        coordinatorHandle: `run:${run.id}`
      })
      expect(firstAuth.notificationMessageId).toBeTruthy()
      const coordMail = db.getMessageById(firstAuth.notificationMessageId!)
      expect(coordMail?.to_handle).toBe(`run:${run.id}`)
      expect(coordMail?.type).toBe('escalation')
      expect(coordMail?.body).toContain('auth_challenge')

      // Pending question_threads row was closed
      const qtRow = db.db
        .prepare('SELECT status FROM question_threads WHERE message_id = ?')
        .get(askMsg.id)
      expect(qtRow?.status).toBe('closed')

      // Second and third auth_challenge still keep reassignmentCount === 0 and task unblocked
      const secondAuth = recordOrchestrationHandBack(db, {
        askId: askMsg.id,
        reason: 'auth_challenge',
        note: 'CAPTCHA retry',
        now: 2200
      })
      expect(secondAuth.reassignmentCount).toBe(0)
      expect(secondAuth.escalated).toBe(false)
      expect(db.getTask(task.id)?.status).not.toBe('blocked')

      // Exclusive lock stays frozen while paused for auth_challenge
      expect(() =>
        provisioner.acquireLease({
          askId: 'ask_hb_concurrent',
          targetBot: 'worker-ops',
          targetChatId: 'chat_2',
          primarySurfaceKind: 'exclusive_resource',
          exclusiveResources: ['resource:acct-9'],
          slaTier: 'routine_ops',
          now: 2500
        })
      ).toThrow(/already held/i)

      // misrouted and out_of_scope DO increment reassignment_count and escalate at >= 2
      const firstMisroute = recordOrchestrationHandBack(db, {
        askId: askMsg.id,
        reason: 'misrouted',
        now: 3000
      })
      expect(firstMisroute.reassignmentCount).toBe(1)
      expect(firstMisroute.escalated).toBe(false)

      const secondMisroute = recordOrchestrationHandBack(db, {
        askId: askMsg.id,
        reason: 'out_of_scope',
        now: 3500
      })
      expect(secondMisroute.reassignmentCount).toBe(2)
      expect(secondMisroute.escalated).toBe(true)
      expect(db.getTask(task.id)?.status).toBe('blocked')
    } finally {
      db.close()
    }
  })
})
