import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextWaterlineGuard } from '../../../../bots/bot-context-waterline-guard'
import { PrimaryContextWaterlineScheduler } from '../../../../bots/bot-context-waterline-scheduler'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { readPrimaryConsoleStatus, rotatePrimaryContextRpc } from './primary-console-rpc'

describe('primary-console-rpc', () => {
  let db: OrchestrationDb

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    db.close()
  })

  it('aggregates live leases, sanitizes raw bash progress, and counts queued composing notices', () => {
    const now = Date.now()
    db.db
      .prepare(`INSERT INTO runs (id, objective) VALUES ('run_test_1', 'Test console aggregation')`)
      .run()
    db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, task_title, spec, status)
         VALUES ('task_1', 'run_test_1', '同步文档索引', 'Sync docs', 'dispatched'),
                ('task_2', 'run_test_1', 'bash: cd /tmp && pnpm test', 'bash: npm test', 'dispatched')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, status, progress_note, dispatched_at)
         VALUES ('disp_1', 'run_test_1', 'task_1', 'dispatched', 'bash: rg -n foo src/', datetime('now')),
                ('disp_2', 'run_test_1', 'task_2', 'dispatched', '正在等待登录验证', datetime('now'))`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type)
         VALUES ('ask_1', 'run_test_1', 'primary', 'worker-a', '整理接口文档', 'body', 'question'),
                ('ask_2', 'run_test_1', 'primary', 'worker-b', 'bash: npm run check', 'body', 'question')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO cross_bot_watchdog_leases (
           ask_id, dispatch_id, target_bot, target_chat_id, orca_session_id,
           primary_surface_kind, sla_tier, sla_deadline_at, heartbeat_at, expires_at, state, updated_at
         ) VALUES
           ('ask_1', 'disp_1', 'bot-alpha', 'chat-alpha-1', 'sess-alpha-1', 'chat_only', 'routine_ops', ?, ?, ?, 'active', ?),
           ('ask_2', 'disp_2', 'bot-beta', 'chat-beta-1', 'sess-beta-1', 'exclusive_resource', 'routine_ops', ?, ?, ?, 'paused_auth_challenge', ?)`
      )
      .run(now + 60_000, now, now + 120_000, now, now + 60_000, now, now + 120_000, now)
    db.db
      .prepare(
        `INSERT INTO outbox_send_intents (
           intent_id, proposer_session_id, target_channel_anchor, severity, rendered_body, gate_status, created_at
         ) VALUES ('out_queued_1', 'sess-primary', 'owner:dm', 'L2', 'Reminder body', 'queued', ?)`
      )
      .run(now)

    const snapshot = readPrimaryConsoleStatus(db, null, { primarySessionId: 'sess-primary' })
    expect(snapshot.deferredComposingNoticeCount).toBe(1)
    expect(snapshot.context?.activeDelegationsCount).toBe(2)

    const alpha = snapshot.bots.find((entry) => entry.botId === 'bot-alpha')
    expect(alpha?.state).toBe('working')
    expect(alpha?.taskTitle).toBe('整理接口文档')
    // Raw bash progress note must be sanitized away.
    expect(alpha?.activeTasks[0]?.progressText).toBeNull()

    const beta = snapshot.bots.find((entry) => entry.botId === 'bot-beta')
    expect(beta?.state).toBe('auth_challenge')
    expect(beta?.activeTasks[0]?.needsVerification).toBe(true)
    // Raw bash message subject and task title must both be sanitized away.
    expect(beta?.activeTasks[0]?.title).toBeNull()
  })

  it('rotates primary session via serial /clear lineage and preserves rotation summary', async () => {
    const guard = new ContextWaterlineGuard()
    guard.recordHumanInput('sess-root', '请帮我整理本季度的项目进展与后续里程碑')
    guard.recordAssistantOutput('sess-root', '好的，已经开始梳理。', 36_000)

    const onRotated = vi.fn()
    const conversationCommand = vi.fn(async () => ({ ok: true as const }))
    const scheduler = new PrimaryContextWaterlineScheduler({
      guard,
      getDb: () => db,
      isPrimarySession: () => true,
      resolveCanonicalSessionId: () => 'sess-root',
      onRotated,
      getHost: () => ({
        deps: {
          store: {
            getRecord: () => ({ provider: 'claude', lease: { runtimeFence: 7 } })
          },
          agents: {
            capabilities: () => ({ compact: true })
          }
        },
        conversationCommand
      })
    })

    const before = scheduler.getContextStatus('sess-root')
    expect(before.usagePercent).toBeGreaterThanOrEqual(80)
    expect(before.lastRotationSummary).toBeNull()

    const rotated = await rotatePrimaryContextRpc(
      {
        getPrimaryContextStatus: (id) => scheduler.getContextStatus(id),
        rotatePrimaryContextNow: (id) => scheduler.forceRotateSession(id)
      },
      { sessionId: 'sess-root' }
    )
    expect(rotated.rotated).toBe(true)
    expect(rotated.rootSessionId).toBe('sess-root')
    expect(conversationCommand).toHaveBeenCalledTimes(1)
    expect(onRotated).toHaveBeenCalledTimes(1)
    expect(rotated.summary?.recentHighlights[0]).toContain('整理本季度的项目进展')

    const after = scheduler.getContextStatus('sess-root')
    expect(after.usagePercent).toBeLessThan(before.usagePercent)
    expect(after.lastRotationSummary).not.toBeNull()
    scheduler.dispose()
  })

  it('rejects forceRotateSession when called on a non-primary session (M-02)', async () => {
    const guard = new ContextWaterlineGuard()
    const conversationCommand = vi.fn(async () => ({ ok: true as const }))
    const scheduler = new PrimaryContextWaterlineScheduler({
      guard,
      getDb: () => db,
      isPrimarySession: (id) => id === 'sess-primary',
      resolveCanonicalSessionId: (id) => id,
      getHost: () => ({
        deps: {
          store: {
            getRecord: () => ({ provider: 'claude', lease: { runtimeFence: 3 } })
          },
          agents: { capabilities: () => ({ compact: true }) }
        },
        conversationCommand
      })
    })

    const refused = await scheduler.forceRotateSession('sess-worker-1')
    expect(refused).toEqual({ rotated: false, abortedReason: 'not_primary_session' })
    expect(conversationCommand).not.toHaveBeenCalled()
    scheduler.dispose()
  })
})
