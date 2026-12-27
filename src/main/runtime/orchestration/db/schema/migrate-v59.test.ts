import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

const EXPECTED_V59_TABLES = [
  'bot_capability_bundles',
  'program_manifests',
  'scope_anchor_bindings',
  'cross_bot_watchdog_leases',
  'm3_capability_grants',
  'owner_principal_aliases',
  'outbox_send_intents',
  'security_approval_requests'
] as const

const EXPECTED_V59_INDEXES = [
  'idx_program_manifests_scope',
  'idx_watchdog_active_surface_lock',
  'idx_m3_grants_dispatch',
  'idx_outbox_intents_status',
  'idx_security_approvals_pending'
] as const

describe('v59 harness control-plane schema migration', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function seedV58Database() {
    const directory = mkdtempSync(join(tmpdir(), 'orca-v59-'))
    directories.push(directory)
    const path = join(directory, 'orchestration.db')
    const seeded = new OrchestrationDb(path)
    const run = seeded.createRun({
      objective: 'v58 run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: null
    })
    const task = seeded.createTask({ runId: run.id, spec: 'v58 existing task' })
    seeded.close()

    const raw = new Database(path)
    for (const table of EXPECTED_V59_TABLES) {
      raw.exec(`DROP TABLE IF EXISTS ${table}`)
    }
    for (const col of [
      'verification_status',
      'mandate_tier',
      'primary_surface_kind',
      'is_integration_node',
      'reassignment_count'
    ]) {
      raw.exec(`ALTER TABLE tasks DROP COLUMN ${col}`)
    }
    raw.pragma('user_version = 58')
    raw.close()
    return { path, taskId: task.id }
  }

  it('upgrades a v58 database idempotently to v59 with all 8 tables, indexes, and task columns', () => {
    const { path, taskId } = seedV58Database()
    const first = new OrchestrationDb(path)
    try {
      expect(first.db.pragma('user_version', { simple: true })).toBe(59)
      for (const table of EXPECTED_V59_TABLES) {
        const exists = first.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(table)
        expect(exists, `missing table ${table}`).toBeTruthy()
      }
      for (const index of EXPECTED_V59_INDEXES) {
        const exists = first.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get(index)
        expect(exists, `missing index ${index}`).toBeTruthy()
      }
      // Forward-compatible columns exist on watchdog leases and security approvals
      expect(first.hasColumn('cross_bot_watchdog_leases', 'last_failure_diff_fingerprint')).toBe(
        true
      )
      expect(first.hasColumn('security_approval_requests', 'origin_session_id')).toBe(true)
      expect(first.hasColumn('security_approval_requests', 'origin_message_id')).toBe(true)

      const task = first.getTask(taskId)
      expect(task).toMatchObject({
        id: taskId,
        verification_status: 'unverified',
        mandate_tier: 'M1_READ_AND_REPORT',
        primary_surface_kind: 'chat_only',
        is_integration_node: 0,
        reassignment_count: 0
      })
    } finally {
      first.close()
    }

    // Re-opening is idempotent
    const second = new OrchestrationDb(path)
    try {
      expect(second.db.pragma('user_version', { simple: true })).toBe(59)
      expect(second.getTask(taskId)?.reassignment_count).toBe(0)
    } finally {
      second.close()
    }
  })

  it('enforces security_approval_requests CHECK constraints (mirror_to_external_im and decided_by_caller_kind)', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const insertSql = `INSERT INTO security_approval_requests
        (approval_id, approval_kind, target_ref_id, payload_digest, decision_card_json,
         mirror_to_external_im, origin_session_id, origin_message_id, status,
         decided_by_caller_kind, decided_at, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

      // Valid pending row with nullable origin_session_id / origin_message_id
      db.db
        .prepare(insertSql)
        .run(
          'apr_valid',
          'capability_bundle_apply',
          'bot-alpha',
          'sha256-digest-1',
          '{}',
          0,
          'sess_origin_1',
          'msg_origin_1',
          'pending',
          null,
          null,
          2000,
          1000
        )

      // Rejects mirror_to_external_im = 1
      expect(() =>
        db.db
          .prepare(insertSql)
          .run(
            'apr_bad_mirror',
            'capability_bundle_apply',
            'bot-alpha',
            'sha256-digest-2',
            '{}',
            1,
            null,
            null,
            'pending',
            null,
            null,
            2000,
            1000
          )
      ).toThrow(/CHECK constraint failed/i)

      // Rejects decided_by_caller_kind = 'local-cli'
      expect(() =>
        db.db
          .prepare(insertSql)
          .run(
            'apr_bad_caller',
            'm3_action_grant',
            'grant-1',
            'sha256-digest-3',
            '{}',
            0,
            null,
            null,
            'approved',
            'local-cli',
            1500,
            2000,
            1000
          )
      ).toThrow(/CHECK constraint failed/i)

      // Accepts desktop and host_own_phone
      db.db
        .prepare(insertSql)
        .run(
          'apr_desktop',
          'standing_program_activate',
          'prog-1',
          'sha256-digest-4',
          '{}',
          0,
          null,
          null,
          'approved',
          'desktop',
          1500,
          2000,
          1000
        )
      db.db
        .prepare(insertSql)
        .run(
          'apr_phone',
          'skill_script_promotion',
          'skill-1',
          'sha256-digest-5',
          '{}',
          0,
          null,
          null,
          'approved',
          'host_own_phone',
          1500,
          2000,
          1000
        )
    } finally {
      db.close()
    }
  })

  it('enforces partial unique index on cross_bot_watchdog_leases.surface_lock_key for active/nudged/paused_auth_challenge', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const insertLease = `INSERT INTO cross_bot_watchdog_leases
        (ask_id, dispatch_id, target_bot, target_chat_id, primary_surface_kind,
         mounted_resources_json, surface_lock_key, lease_epoch, tainted_external,
         sla_tier, sla_deadline_at, heartbeat_at, expires_at, state, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

      db.db
        .prepare(insertLease)
        .run(
          'ask_1',
          'ctx_1',
          'bot-ops',
          'chat_1',
          'exclusive_resource',
          '{}',
          'resource:acct-1',
          1,
          0,
          'routine_ops',
          5000,
          1000,
          4000,
          'active',
          1000
        )

      // Concurrent active lease on the same surface_lock_key fails
      expect(() =>
        db.db
          .prepare(insertLease)
          .run(
            'ask_2',
            'ctx_2',
            'bot-ops',
            'chat_2',
            'exclusive_resource',
            '{}',
            'resource:acct-1',
            1,
            0,
            'routine_ops',
            5000,
            1000,
            4000,
            'active',
            1000
          )
      ).toThrow(/UNIQUE constraint failed/i)

      // Paused auth challenge keeps the lock held
      db.db
        .prepare(
          `UPDATE cross_bot_watchdog_leases SET state = 'paused_auth_challenge', bound_turn_id = NULL, lease_epoch = lease_epoch + 1 WHERE ask_id = 'ask_1'`
        )
        .run()
      expect(() =>
        db.db
          .prepare(insertLease)
          .run(
            'ask_3',
            'ctx_3',
            'bot-ops',
            'chat_3',
            'exclusive_resource',
            '{}',
            'resource:acct-1',
            1,
            0,
            'routine_ops',
            5000,
            1000,
            4000,
            'nudged',
            1000
          )
      ).toThrow(/UNIQUE constraint failed/i)

      // Once resolved, another dispatch may acquire the same surface_lock_key
      db.db
        .prepare(
          `UPDATE cross_bot_watchdog_leases SET state = 'resolved', lease_epoch = lease_epoch + 1 WHERE ask_id = 'ask_1'`
        )
        .run()
      db.db
        .prepare(insertLease)
        .run(
          'ask_4',
          'ctx_4',
          'bot-ops',
          'chat_4',
          'exclusive_resource',
          '{}',
          'resource:acct-1',
          4,
          0,
          'routine_ops',
          6000,
          2000,
          5000,
          'active',
          2000
        )

      const count = db.db
        .prepare(
          `SELECT COUNT(*) AS n FROM cross_bot_watchdog_leases WHERE surface_lock_key = 'resource:acct-1'`
        )
        .get() as { n: number }
      expect(count.n).toBe(2)
    } finally {
      db.close()
    }
  })
})
