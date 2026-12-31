import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HostOutboxDispatcher,
  submitOutboxSendIntent
} from '../../../../notifications/host-outbox-dispatcher'
import { claimQueuedOutboxIntents } from '../../../../notifications/host-outbox-intent-store'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { installHarnessRuntimeLifecycle } from '../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { readHarnessInboxSnapshot, resolveOutboxIntentRpc } from './inbox-hub-rpc'

/** Dynamically assembled synthetic test credential so static secret scanners produce zero hits (m-01). */
function syntheticSecretToken(): string {
  return ['sk', 'synthetic', '1234567890abcdef1234'].join('-')
}

describe('inbox-hub-rpc', () => {
  let db: OrchestrationDb

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    db.close()
  })

  it('aggregates chat approvals, chatless proposals, outbox confirms/interceptions, and background records without exposing secrets', () => {
    const now = Date.now()
    const digest = 'a'.repeat(64)
    const fakeSecret = syntheticSecretToken()
    db.db
      .prepare(
        `INSERT INTO security_approval_requests (
           approval_id, approval_kind, target_ref_id, payload_digest, decision_card_json,
           mirror_to_external_im, origin_session_id, status, expires_at, created_at
         ) VALUES
           ('apr_chat_1', 'm3_action_grant', 'act_1', ?, '{"title":"确认执行发布变更"}', 0, 'sess-primary', 'pending', ?, ?),
           ('apr_bg_1', 'skill_script_promotion', 'skill_1', ?, '{"title":"收录周报整理技能","skillName":"weekly-report"}', 0, NULL, 'pending', ?, ?)`
      )
      .run(digest, now + 60_000, now, digest, now + 60_000, now - 1000)

    db.db
      .prepare(
        `INSERT INTO outbox_send_intents (
           intent_id, proposer_session_id, target_channel_anchor, severity,
           rendered_body, gate_status, created_at
         ) VALUES
           ('out_confirm_1', 'sess-primary', 'slack:#updates', 'L2', '本周进展已汇总完毕', 'pending_confirm', ?),
           ('out_secret_1', 'sess-primary', 'slack:#updates', 'L2', ?, 'rejected_policy', ?),
           ('out_bg_1', 'sess-cron', 'owner:quiet', 'L1', '定时巡检已完成，全部正常', 'coalesced_l1', ?)`
      )
      .run(now - 2000, `Header\napi_key=${fakeSecret}\nFooter`, now - 3000, now - 4000)

    const snapshot = readHarnessInboxSnapshot(db)
    expect(snapshot.approvals).toHaveLength(2)
    expect(snapshot.outboxItems).toHaveLength(2)
    expect(snapshot.backgroundRecords).toHaveLength(1)
    expect(snapshot.pendingConfirmCount).toBe(4)

    const confirmItem = snapshot.outboxItems.find((item) => item.intentId === 'out_confirm_1')
    expect(confirmItem?.kind).toBe('outbound_confirm')
    expect(confirmItem?.privacyPassed).toBe(true)

    const intercepted = snapshot.outboxItems.find((item) => item.intentId === 'out_secret_1')
    expect(intercepted?.kind).toBe('security_interception')
    expect(intercepted?.privacyPassed).toBe(false)
    expect(intercepted?.canRedactAndResubmit).toBe(true)
    expect(intercepted?.interceptionReason).toBe('secret_detected')
    expect(intercepted?.previewBody).not.toContain(fakeSecret)
  })

  it('end-to-end B-01: submitOutboxSendIntent redacts without plaintext -> pending_confirm never auto-flushes on blur -> approve_send calls real deliver adapter', async () => {
    const now = Date.now()
    const fakeSecret = syntheticSecretToken()
    const deliveredBodies: string[] = []
    const deliverSpy = vi.fn(async (intent: { renderedBody: string }) => {
      deliveredBodies.push(intent.renderedBody)
    })

    const lifecycle = installHarnessRuntimeLifecycle(db, {
      deliverOutboxIntent: deliverSpy,
      now: () => now
    })
    try {
      // 1. Submit message containing synthetic secret -> intercepted & stored redacted (zero plaintext in SQLite)
      const submitted = await submitOutboxSendIntent(
        db,
        {
          proposerSessionId: 'sess-primary',
          targetChannelAnchor: 'slack_thread:T1:C1',
          severity: 'L2',
          renderedBody: `Weekly summary ready.\napi_key=${fakeSecret}\nNext milestone scheduled.`
        },
        { anchoredChannels: new Set(['slack_thread:T1:C1']), deliver: deliverSpy, now: () => now }
      )
      expect(submitted.intent.gateStatus).toBe('rejected_policy')
      expect(submitted.rejectedReason).toBe('secret_detected')
      expect(submitted.intent.renderedBody).not.toContain(fakeSecret)
      expect(submitted.intent.renderedBody).toContain('Weekly summary ready.')

      // Verify raw SQLite row contains zero plaintext secret
      const storedRow = db.db
        .prepare('SELECT rendered_body, gate_status FROM outbox_send_intents WHERE intent_id = ?')
        .get(submitted.intent.intentId)
      expect(String(storedRow?.rendered_body ?? '')).not.toContain(fakeSecret)

      // 2. Owner triggers redact_and_resubmit -> transitions to `pending_confirm` (NOT `queued`)
      const desktopCtx = { caller: { kind: 'desktop' } as never }
      const resubmitted = await resolveOutboxIntentRpc(
        db,
        { intentId: submitted.intent.intentId, action: 'redact_and_resubmit' },
        desktopCtx,
        { now: () => now + 100 }
      )
      expect(resubmitted.gateStatus).toBe('pending_confirm')

      // 3. Composer blur auto-flush (`claimQueuedOutboxIntents` / `flushQueuedIntents`) MUST NOT auto-send `pending_confirm`!
      expect(claimQueuedOutboxIntents(db, now + 200)).toEqual([])
      const dispatcher = new HostOutboxDispatcher(db, {
        deliver: deliverSpy,
        isUserComposing: () => false,
        now: () => now + 200
      })
      expect(await dispatcher.flushQueuedIntents()).toEqual([])
      expect(deliverSpy).not.toHaveBeenCalled()
      dispatcher.dispose()

      // Snapshot now shows privacyPassed=true outbound_confirm ready for local approval
      const midSnapshot = readHarnessInboxSnapshot(db)
      const ready = midSnapshot.outboxItems.find((i) => i.intentId === submitted.intent.intentId)
      expect(ready?.kind).toBe('outbound_confirm')
      expect(ready?.privacyPassed).toBe(true)
      expect(ready?.previewBody).toBe('Weekly summary ready.\nNext milestone scheduled.')

      // 4. Failed delivery must NOT mark delivered in SQLite
      await expect(
        resolveOutboxIntentRpc(
          db,
          { intentId: submitted.intent.intentId, action: 'approve_send' },
          desktopCtx,
          {
            now: () => now + 300,
            deliver: async () => {
              throw new Error('upstream_channel_down')
            }
          }
        )
      ).rejects.toThrow(/upstream_channel_down/)
      const stillPending = db.db
        .prepare('SELECT gate_status FROM outbox_send_intents WHERE intent_id = ?')
        .get(submitted.intent.intentId)
      expect(stillPending?.gate_status).toBe('pending_confirm')

      // 5. Real approve_send invokes installed dispatcher deliver adapter and marks delivered
      const approved = await resolveOutboxIntentRpc(
        db,
        { intentId: submitted.intent.intentId, action: 'approve_send' },
        desktopCtx,
        { now: () => now + 400 }
      )
      expect(approved.gateStatus).toBe('delivered')
      expect(deliverSpy).toHaveBeenCalledTimes(1)
      expect(deliveredBodies).toEqual(['Weekly summary ready.\nNext milestone scheduled.'])
    } finally {
      lifecycle.dispose()
    }
  })

  it('rejects non-local callers and disallows redact_and_resubmit when no non-secret text remains', async () => {
    const now = Date.now()
    const fakeSecret = syntheticSecretToken()
    const secretOnly = await submitOutboxSendIntent(
      db,
      {
        proposerSessionId: 'sess-1',
        targetChannelAnchor: 'slack_thread:T1:C1',
        severity: 'L2',
        renderedBody: `api_key=${fakeSecret}`
      },
      { anchoredChannels: new Set(['slack_thread:T1:C1']), now: () => now }
    )

    const snapshot = readHarnessInboxSnapshot(db)
    const item = snapshot.outboxItems.find((i) => i.intentId === secretOnly.intent.intentId)
    expect(item?.canRedactAndResubmit).toBe(false)

    // Non-local caller rejected
    await expect(
      resolveOutboxIntentRpc(
        db,
        { intentId: secretOnly.intent.intentId, action: 'discard' },
        { caller: { kind: 'paired-device', agent: true } as never }
      )
    ).rejects.toThrow()

    // Redact-and-resubmit rejected when empty after stripping secret line
    await expect(
      resolveOutboxIntentRpc(
        db,
        { intentId: secretOnly.intent.intentId, action: 'redact_and_resubmit' },
        { caller: { kind: 'desktop' } as never }
      )
    ).rejects.toThrow(/No sendable content/i)

    // Discard succeeds
    const discarded = await resolveOutboxIntentRpc(
      db,
      { intentId: secretOnly.intent.intentId, action: 'discard' },
      { caller: { kind: 'desktop' } as never }
    )
    expect(discarded.gateStatus).toBe('suppressed_l0')
  })
})
