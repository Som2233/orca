// SSOT Ch.5 E2E-01 & E2E-02 (standing program observe gate, single-lease lock, transport guard, execFile, ~/.ssh, M3).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BotCapabilityBundleStore } from '../../bot-capabilities/bot-capability-bundle-store'
import {
  assertAllowedMountPaths,
  computeCanonicalPayloadDigest
} from '../../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../../bot-capabilities/security-approval-verification'
import { addCliRegistryEntry } from '../../cli-tools/cli-registry-store'
import { acquireFencedResourceLease } from '../execution-surface-provisioner'
import { StandingProgramStore } from '../standing-program-store'
import { execAuthorizedCliNoShell } from '../tool-relay/authorized-cli-executor'
import {
  enforceMandateGateway,
  issueSessionCallerToken
} from '../../runtime/rpc/dispatch/mandate-gateway-guard'
import { decideSecurityApprovalRpc } from '../../runtime/rpc/methods/harness/security-approval-methods'
import {
  createHarnessE2eEnv,
  DESKTOP_CALLER_CONTEXT,
  LOCAL_CLI_CALLER_CONTEXT,
  makeCompositeBundle
} from './harness-e2e-fixtures'

export function registerE2e01And02(): void {
  it('E2E-01: standing program activation (setup -> observe), mother Item & scopes/acct-*/SCOPE.md, 7-day observe write-RPC block', async () => {
    const env = await createHarnessE2eEnv('e2e-01-')
    try {
      const store = new StandingProgramStore(env.db, {
        userDataPath: env.userDataPath,
        homeDir: env.homeDir
      })
      const scopeKey = 'acct-cloud-fleet'
      const scopeFile = join(env.memoryRoot, 'scopes', scopeKey, 'SCOPE.md')
      await fsp.mkdir(join(env.memoryRoot, 'scopes', scopeKey), { recursive: true })
      await fsp.writeFile(
        scopeFile,
        '# SCOPE: acct-cloud-fleet\n## Redlines\n- [pinned] Never rotate prod keys in observe mode.\n',
        'utf8'
      )

      const proposal = await store.proposeStandingProgram({
        manifest: {
          schemaVersion: 1,
          programId: 'prog_cloud_15',
          title: 'Manage 15 Cloud & SaaS Accounts',
          scopeTag: 'account-ops',
          scopeKey,
          mountsRef: {
            readOnlyPaths: [env.workspaceDir],
            writablePaths: [],
            worktreeRepos: [],
            exclusiveResources: ['acct:aws-prod']
          },
          parentItemNumber: 101,
          phase: 'setup',
          observeMinDays: 7,
          defaultMandateTier: 'M1_READ_AND_REPORT',
          ownerPrincipal: 'orca:owner:desktop',
          allowedPrincipals: ['orca:owner:desktop']
        },
        allowOwnerDirect: true
      })

      const decided = await decideSecurityApprovalRpc(
        env.db,
        {
          approvalId: proposal.approvalId,
          decision: 'approve',
          payloadDigest: proposal.payloadDigest
        },
        DESKTOP_CALLER_CONTEXT,
        { userDataPath: env.userDataPath, homeDir: env.homeDir }
      )
      expect(decided.status).toBe('approved')
      expect(decided.mirrorToExternalIm).toBe(0)
      expect(decided.activation).toEqual({
        kind: 'standing_program_activate',
        programId: 'prog_cloud_15'
      })

      expect(store.getProgram('prog_cloud_15')?.manifest.phase).toBe('setup')
      const observed = await store.transitionPhase('prog_cloud_15', 'observe')
      expect(observed.manifest.phase).toBe('observe')
      expect(observed.manifest.parentItemNumber).toBe(101)
      expect(await fsp.readFile(scopeFile, 'utf8')).toContain('[pinned]')

      // n-01: Live program_manifests.phase === 'observe' clamps even an explicit M2 write to M1 read-only.
      expect(() =>
        enforceMandateGateway({
          db: env.db,
          method: 'files.write',
          params: { path: join(env.workspaceDir, 'x.txt') },
          programId: 'prog_cloud_15',
          mandateTier: 'M2_REVERSIBLE_ROUTINE'
        })
      ).toThrow(/mandate_denied|M1_READ_AND_REPORT/)
    } finally {
      await env.cleanup()
    }
  })

  it('E2E-02: single-lease resource_not_leased block, local-cli transport reject, execFile(shell:false), ~/.ssh blacklist, M3 checkout handoff & zero Slack mirror', async () => {
    const env = await createHarnessE2eEnv('e2e-02-')
    try {
      const bundleStore = new BotCapabilityBundleStore(env.db, {
        userDataPath: env.userDataPath,
        homeDir: env.homeDir
      })
      const bundle = makeCompositeBundle('bot-ops', {
        authorizedCliCommands: ['node'],
        exclusiveResources: ['acct:aws-prod', 'acct:saas-billing'],
        writablePaths: [env.workspaceDir]
      })
      const prop = await bundleStore.proposeCapabilityBundle({ bundle })

      await expect(
        decideSecurityApprovalRpc(
          env.db,
          { approvalId: prop.approvalId, decision: 'approve', payloadDigest: prop.payloadDigest },
          LOCAL_CLI_CALLER_CONTEXT,
          { userDataPath: env.userDataPath, homeDir: env.homeDir }
        )
      ).rejects.toThrow(/desktop|host_own_phone|local-cli|approval/i)

      const approved = await decideSecurityApprovalRpc(
        env.db,
        { approvalId: prop.approvalId, decision: 'approve', payloadDigest: prop.payloadDigest },
        DESKTOP_CALLER_CONTEXT,
        { userDataPath: env.userDataPath, homeDir: env.homeDir }
      )
      expect(approved.status).toBe('approved')
      expect(approved.mirrorToExternalIm).toBe(0)

      const lease = acquireFencedResourceLease(env.db, {
        askId: 'ask_res_a',
        dispatchId: 'dsp_res_a',
        targetBot: 'bot-ops',
        targetChatId: 'chat-ops',
        orcaSessionId: 'sess-ops-1',
        boundProcessIncarnation: 'proc-1',
        boundTurnId: 'turn-1',
        primarySurfaceKind: 'exclusive_resource',
        surfaceLockKey: 'resource:acct:aws-prod',
        slaTier: 'routine_ops'
      })
      const issued = issueSessionCallerToken({
        orcaSessionId: 'sess-ops-1',
        processIncarnation: 'proc-1',
        askId: lease.askId,
        dispatchId: 'dsp_res_a',
        botId: 'bot-ops'
      })
      expect(() =>
        enforceMandateGateway({
          db: env.db,
          method: 'files.write',
          params: {},
          botId: 'bot-ops',
          mandateTier: 'M2_REVERSIBLE_ROUTINE',
          targetResourceKey: 'resource:acct:saas-billing',
          callerFencing: { callerToken: issued.token, askId: lease.askId, requireCallerToken: true }
        })
      ).toThrow(/resource_not_leased|not leased/i)

      await addCliRegistryEntry(
        { command: 'node', label: 'Node', description: 'Node runtime' },
        env.userDataPath
      )
      await expect(
        execAuthorizedCliNoShell({
          db: env.db,
          botId: 'bot-ops',
          command: 'node',
          args: ['-e', 'console.log(1); whoami'],
          userDataPath: env.userDataPath,
          rejectShellMetacharArgs: true,
          resolveCommand: async () => process.execPath
        })
      ).rejects.toThrow(/metachar|injection|shell/i)

      await expect(
        assertAllowedMountPaths(
          { readOnlyPaths: [], writablePaths: [join(env.homeDir, '.ssh')] },
          { homeDir: env.homeDir, userDataPath: env.userDataPath }
        )
      ).rejects.toThrow(/forbidden|sensitive|denied|ssh/i)

      const m3Payload = { action: 'renew_plan', resource: 'resource:acct:aws-prod' }
      const m3Digest = computeCanonicalPayloadDigest(m3Payload)
      insertPendingSecurityApproval(env.db, {
        approvalId: 'apr_m3_funds_01',
        approvalKind: 'm3_action_grant',
        targetRefId: 'dsp_res_a',
        payloadDigest: m3Digest,
        decisionCardJson: JSON.stringify({
          kind: 'm3_action_grant',
          grantMode: 'bounded_ui_lease',
          dispatchId: 'dsp_res_a',
          askId: lease.askId,
          targetBot: 'bot-ops',
          canonicalParams: m3Payload,
          actionSummary: 'Prepare billing renewal up to checkout',
          allowedResourceKey: 'resource:acct:aws-prod',
          allowedOrigins: ['https://billing.example.com'],
          allowedActionClasses: ['prepare_checkout'],
          maxWriteOps: 2,
          finalCommitGate: 'checkout_handoff_to_human'
        }),
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now()
      })
      const m3Decided = await decideSecurityApprovalRpc(
        env.db,
        { approvalId: 'apr_m3_funds_01', decision: 'approve', payloadDigest: m3Digest },
        DESKTOP_CALLER_CONTEXT
      )
      expect(m3Decided.mirrorToExternalIm).toBe(0)
      const grantToken =
        m3Decided.activation.kind === 'm3_action_grant' ? m3Decided.activation.grantToken : ''
      expect(grantToken).toBeTruthy()
      expect(() =>
        enforceMandateGateway({
          db: env.db,
          method: 'connector.act',
          params: { action: 'pay' },
          botId: 'bot-ops',
          mandateTier: 'M3_HIGH_IMPACT_GATED',
          targetResourceKey: 'resource:acct:aws-prod',
          currentOrigin: 'https://billing.example.com',
          actionClass: 'final_payment',
          m3GrantToken: grantToken,
          requireM3Grant: true,
          callerFencing: { callerToken: issued.token, askId: lease.askId, requireCallerToken: true }
        })
      ).toThrow(/checkout_handoff_to_human|handoff|payment|not allowed|direct_connector/i)
    } finally {
      await env.cleanup()
    }
  })
}
