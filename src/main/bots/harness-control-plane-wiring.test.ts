import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertCrossBotDepthOne } from '../runtime/orchestration/db/dispatch-depth'
import { recordOrchestrationHandBack } from '../runtime/orchestration/db/messages/helper-mailbox-hand-back'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from './bot-items-store'
import { botRulesBlock } from './bot-preamble'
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

  it('enforces Orca-layer Depth-1 via isBotPrimary (SRC-12)', () => {
    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: 'primary-bot',
        senderBot: { id: 'worker-bot' },
        targetBotId: 'other-bot',
        type: 'question',
        newChat: true
      })
    ).toThrow(/Depth-1/i)

    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: 'primary-bot',
        senderBot: { id: 'primary-bot' },
        targetBotId: 'worker-bot',
        type: 'handoff',
        newChat: true
      })
    ).toThrow(/--type question and --chat new/i)

    expect(() =>
      assertCrossBotDepthOne({
        primaryBotId: 'primary-bot',
        senderBot: { id: 'primary-bot' },
        targetBotId: 'worker-bot',
        type: 'question',
        newChat: false
      })
    ).toThrow(/--type question and --chat new/i)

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
        primaryBotId: null,
        senderBot: { id: 'worker-bot' },
        targetBotId: 'other-bot',
        type: 'handoff',
        newChat: false
      })
    ).not.toThrow()
  })

  it('increments reassignment_count and freezes surface lock on auth_challenge handback (SRC-13)', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'handback test',
        coordinatorHandle: null,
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
      const provisioner = new ExecutionSurfaceProvisioner(db)
      provisioner.acquireLease({
        askId: 'ask_hb_1',
        dispatchId: dispatch.id,
        targetBot: 'worker-ops',
        targetChatId: 'chat_1',
        boundTurnId: 'turn_1',
        primarySurfaceKind: 'exclusive_resource',
        exclusiveResources: ['resource:acct-9'],
        slaTier: 'routine_ops',
        now: 1000
      })

      const first = recordOrchestrationHandBack(db, {
        askId: 'ask_hb_1',
        reason: 'auth_challenge',
        note: '2FA prompt shown',
        now: 2000
      })
      expect(first).toMatchObject({
        askId: 'ask_hb_1',
        reason: 'auth_challenge',
        taskId: task.id,
        reassignmentCount: 1,
        escalated: false,
        leasePaused: true,
        leaseEpoch: 2,
        surfaceLockKey: 'resource:acct-9'
      })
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

      const second = recordOrchestrationHandBack(db, {
        askId: 'ask_hb_1',
        reason: 'misrouted',
        now: 3000
      })
      expect(second.reassignmentCount).toBe(2)
      expect(second.escalated).toBe(true)
      expect(db.getTask(task.id)?.status).toBe('blocked')
    } finally {
      db.close()
    }
  })
})
