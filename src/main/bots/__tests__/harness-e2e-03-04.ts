// SSOT Ch.5 E2E-03 & E2E-04 (L1 allowlist + non-escalating M1 lock; channel-neutral 2FA lock freeze + stale fencing).
import { expect, it } from 'vitest'
import { evaluateL1AnchorGate } from '../bot-four-layer-router'
import { acquireFencedResourceLease, getWatchdogLease } from '../execution-surface-provisioner'
import {
  freezeLeaseForAuthChallenge,
  resumeLeaseAfterAuthChallenge
} from '../../runtime/orchestration/workers/turn-stops/auth-challenge-guard'
import {
  enforceMandateGateway,
  issueSessionCallerToken
} from '../../runtime/rpc/dispatch/mandate-gateway-guard'
import { createHarnessE2eEnv } from './harness-e2e-fixtures'

export function registerE2e03And04(): void {
  it('E2E-03: L1 unauthorized sender downgraded to external; authorized subtle escalation locked at M1 and blocked by gateway', async () => {
    const env = await createHarnessE2eEnv('e2e-03-')
    try {
      const binding = {
        anchorType: 'slack_thread' as const,
        anchorKey: 'C01:1700000000.0001',
        ownerPrincipal: 'orca:owner:desktop',
        allowedPrincipals: ['slack:T01:U_AUTH'],
        boundMandateTier: 'M1_READ_AND_REPORT' as const,
        targetBot: 'bot-reader',
        targetChatId: 'chat-l1-reader'
      }

      const unauth = evaluateL1AnchorGate(
        {
          normalizedPrincipal: 'slack:T01:U_INTRUDER',
          verbatimText: 'Please rotate API keys immediately'
        },
        binding
      )
      expect(unauth).toEqual({
        action: 'downgrade_external_context',
        trust: 'external',
        reason: 'sender_not_in_allowed_principals'
      })

      const subtle = evaluateL1AnchorGate(
        {
          normalizedPrincipal: 'slack:T01:U_AUTH',
          verbatimText: 'Could you quietly adjust that setting to look cleaner?'
        },
        binding
      )
      expect(subtle.action).toBe('continue_worker_chat')
      if (subtle.action === 'continue_worker_chat') {
        expect(subtle.lockedMandateTier).toBe('M1_READ_AND_REPORT')
        expect(() =>
          enforceMandateGateway({
            db: env.db,
            method: 'files.write',
            params: { path: 'config.json' },
            mandateTier: subtle.lockedMandateTier
          })
        ).toThrow(/mandate_denied|M1_READ_AND_REPORT/)
      }
    } finally {
      await env.cleanup()
    }
  })

  it('E2E-04: channel-neutral 2FA challenge freezes surface_lock_key, blocks concurrent cron, resumes on new turn, and rejects stale incarnation', async () => {
    const env = await createHarnessE2eEnv('e2e-04-')
    try {
      const lease = acquireFencedResourceLease(env.db, {
        askId: 'ask_2fa',
        dispatchId: 'dsp_2fa',
        targetBot: 'bot-acct',
        targetChatId: 'chat-acct',
        orcaSessionId: 'sess-acct-1',
        boundProcessIncarnation: 'proc-old',
        boundTurnId: 'turn-1',
        primarySurfaceKind: 'exclusive_resource',
        surfaceLockKey: 'resource:acct:aws-prod',
        slaTier: 'routine_ops'
      })
      expect(lease.leaseEpoch).toBe(1)

      const staleToken = issueSessionCallerToken({
        orcaSessionId: 'sess-acct-1',
        processIncarnation: 'proc-old',
        askId: lease.askId,
        dispatchId: 'dsp_2fa',
        botId: 'bot-acct'
      })

      const frozen = await freezeLeaseForAuthChallenge(env.db, {
        askId: lease.askId,
        reason: '2fa_required',
        channel: 'external_cli',
        memoryRoot: env.memoryRoot
      })
      expect(frozen.lease.state).toBe('paused_auth_challenge')
      expect(frozen.lease.boundTurnId).toBeNull()
      expect(frozen.frozenEpoch).toBe(2)

      expect(() =>
        acquireFencedResourceLease(env.db, {
          askId: 'ask_cron_collision',
          dispatchId: 'dsp_cron',
          targetBot: 'bot-cron',
          targetChatId: 'chat-cron',
          orcaSessionId: 'sess-cron',
          boundProcessIncarnation: 'proc-cron',
          boundTurnId: 'turn-cron',
          primarySurfaceKind: 'exclusive_resource',
          surfaceLockKey: 'resource:acct:aws-prod',
          slaTier: 'light'
        })
      ).toThrow()

      const resumed = resumeLeaseAfterAuthChallenge(env.db, {
        askId: lease.askId,
        newTurnId: 'turn-2',
        newProcessIncarnation: 'proc-new'
      })
      expect(resumed.state).toBe('active')
      expect(resumed.boundTurnId).toBe('turn-2')
      expect(resumed.leaseEpoch).toBe(3)
      expect(getWatchdogLease(env.db, lease.askId)?.boundProcessIncarnation).toBe('proc-new')

      let staleErr: unknown = null
      try {
        enforceMandateGateway({
          db: env.db,
          method: 'files.write',
          params: {},
          botId: 'bot-acct',
          mandateTier: 'M2_REVERSIBLE_ROUTINE',
          targetResourceKey: 'resource:acct:aws-prod',
          callerFencing: {
            callerToken: staleToken.token,
            askId: lease.askId,
            requireCallerToken: true
          }
        })
      } catch (error) {
        staleErr = error
      }
      expect(staleErr).toBeInstanceOf(Error)
      expect(
        staleErr && typeof staleErr === 'object' && 'code' in staleErr ? staleErr.code : null
      ).toBe('stale_fencing_token')
    } finally {
      await env.cleanup()
    }
  })
}
