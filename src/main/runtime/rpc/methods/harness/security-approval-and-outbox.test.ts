import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeCanonicalPayloadDigest } from '../../../../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../../../../bot-capabilities/security-approval-verification'
import { BotCapabilityBundleStore } from '../../../../bot-capabilities/bot-capability-bundle-store'
import { botItemQuestionOriginEnabled } from '../../../../bots/bot-item-question-origin-card'
import {
  acquireFencedResourceLease,
  getWatchdogLease
} from '../../../../bots/execution-surface-provisioner'
import { StandingProgramStore } from '../../../../bots/standing-program-store'
import {
  HostOutboxDispatcher,
  submitOutboxSendIntent
} from '../../../../notifications/host-outbox-dispatcher'
import { createNotificationDeliveryService } from '../../../../notifications/notification-delivery-service'
import {
  resetGlobalComposingState,
  updateGlobalComposingState
} from '../../../../notifications/global-composing-focus-state'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { freezeLeaseForAuthChallenge } from '../../../orchestration/workers/turn-stops/auth-challenge-guard'
import {
  getInstalledHostOutboxDispatcher,
  installHarnessRuntimeLifecycle
} from '../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../callers/rpc-caller-identity'
import {
  clearSessionCallerTokenRegistry,
  ORCA_SESSION_CALLER_TOKEN_ENV
} from '../../dispatch/caller-session-token-registry'
import { getM3Grant } from '../../dispatch/m3-capability-grant-store'
import { LazyRpcMethodLoader } from '../../lazy-rpc-method-group'
import { BOT_CAPABILITIES_SKILL_METHODS } from '../bot-capabilities/bot-capabilities-skill-methods'
import { DEFAULT_LAZY_RPC_METHOD_GROUPS } from '../lazy-rpc-method-groups'
import { decideSecurityApprovalRpc, listSecurityApprovalsRpc } from './security-approval-methods'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTestDb() {
  const dir = makeTempDir('orca-w2b-approval-')
  const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
  return { dir, db }
}

afterEach(() => {
  resetGlobalComposingState()
  clearSessionCallerTokenRegistry()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('SRC-24 + m-03: harness.approvals.decide transport guard, TOCTOU, zero IM mirror & live activations', () => {
  it('registers harness.* in DEFAULT_LAZY_RPC_METHOD_GROUPS and loads via fresh LazyRpcMethodLoader', async () => {
    const loader = new LazyRpcMethodLoader([], DEFAULT_LAZY_RPC_METHOD_GROUPS)
    const decideMethod = await loader.loadMethod('harness.approvals.decide')
    const listMethod = await loader.loadMethod('harness.approvals.list')
    const outboxMethod = await loader.loadMethod('harness.outbox.submit')
    const composingMethod = await loader.loadMethod('harness.attention.reportComposing')
    expect(decideMethod?.name).toBe('harness.approvals.decide')
    expect(listMethod?.name).toBe('harness.approvals.list')
    expect(outboxMethod?.name).toBe('harness.outbox.submit')
    expect(composingMethod?.name).toBe('harness.attention.reportComposing')
  })

  it('rejects local-cli (even with ORCA_SESSION_CALLER_TOKEN_ENV stripped), bot-share, and plugins; allows desktop and host_own_phone', async () => {
    const { dir, db } = makeTestDb()
    const userDataPath = join(dir, 'user-data')
    const sourceDir = join(dir, 'staged-deploy-check')
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(sourceDir, { recursive: true })
    writeFileSync(join(sourceDir, 'SKILL.md'), '# Deploy Check\nVerify deploy health.\n', 'utf8')
    writeFileSync(join(sourceDir, 'check.mjs'), 'console.log("ok")\n', 'utf8')
    const payload = { kind: 'skill_script_promotion', slug: 'deploy-check', sourceDir }
    const digest = computeCanonicalPayloadDigest(payload)
    const now = 1_700_000_000_000

    insertPendingSecurityApproval(db, {
      approvalId: 'apr_guard_1',
      approvalKind: 'skill_script_promotion',
      targetRefId: 'deploy-check',
      payloadDigest: digest,
      decisionCardJson: JSON.stringify(payload),
      originSessionId: 'session-origin-1',
      expiresAt: now + 60_000,
      createdAt: now
    })

    const savedTokenEnv = process.env[ORCA_SESSION_CALLER_TOKEN_ENV]
    delete process.env[ORCA_SESSION_CALLER_TOKEN_ENV]
    try {
      await expect(
        decideSecurityApprovalRpc(
          db,
          { approvalId: 'apr_guard_1', decision: 'approve', payloadDigest: digest },
          { caller: LOCAL_CLI_RPC_CALLER },
          { now: () => now }
        )
      ).rejects.toMatchObject({ code: 'approval_caller_forbidden' })

      await expect(
        decideSecurityApprovalRpc(
          db,
          { approvalId: 'apr_guard_1', decision: 'approve', payloadDigest: digest },
          {
            caller: { kind: 'paired-device', deviceId: 'dev-teammate' },
            clientKind: 'mobile',
            callerScope: { kind: 'bot-share', accountId: 'acct-mate', botId: 'bot-1' }
          },
          { now: () => now }
        )
      ).rejects.toMatchObject({ code: 'approval_caller_forbidden' })

      await expect(
        decideSecurityApprovalRpc(
          db,
          { approvalId: 'apr_guard_1', decision: 'approve', payloadDigest: digest },
          { caller: DESKTOP_RPC_CALLER, plugin: { key: 'plug', name: 'plug' } },
          { now: () => now }
        )
      ).rejects.toMatchObject({ code: 'approval_caller_forbidden' })

      // TOCTOU digest mismatch rejected even for desktop caller
      await expect(
        decideSecurityApprovalRpc(
          db,
          { approvalId: 'apr_guard_1', decision: 'approve', payloadDigest: '0'.repeat(64) },
          { caller: DESKTOP_RPC_CALLER },
          { now: () => now }
        )
      ).rejects.toMatchObject({ code: 'approval_digest_mismatch' })

      // Host own phone (owner scope) succeeds and activates skill_script_promotion into skill-vault + control-plane/scripts
      const phoneResult = await decideSecurityApprovalRpc(
        db,
        { approvalId: 'apr_guard_1', decision: 'approve', payloadDigest: digest },
        {
          caller: { kind: 'paired-device', deviceId: 'phone-owner' },
          clientKind: 'mobile',
          pairedDeviceParentId: undefined,
          callerScope: { kind: 'owner' }
        },
        { now: () => now, userDataPath }
      )
      expect(phoneResult.status).toBe('approved')
      expect(phoneResult.decidedByCallerKind).toBe('host_own_phone')
      expect(phoneResult.mirrorToExternalIm).toBe(0)
      expect(phoneResult.activation).toMatchObject({
        kind: 'skill_script_promotion',
        targetRefId: 'deploy-check',
        slug: 'deploy-check'
      })
      const promotedSkillMd = join(userDataPath, 'skill-vault', 'deploy-check', 'SKILL.md')
      const promotedCheck = join(userDataPath, 'control-plane', 'scripts', 'check.deploy-check.mjs')
      expect(existsSync(promotedSkillMd)).toBe(true)
      expect(readFileSync(promotedSkillMd, 'utf8')).toContain('Deploy Check')
      expect(existsSync(promotedCheck)).toBe(true)
      expect(botItemQuestionOriginEnabled({ enabled: true, isSecurityApproval: true })).toBe(false)
    } finally {
      if (savedTokenEnv !== undefined) {
        process.env[ORCA_SESSION_CALLER_TOKEN_ENV] = savedTokenEnv
      }
      db.close()
    }
  })

  it('activates all 4 approval_kind paths atomically (capability_bundle_apply, standing_program_activate, auth_challenge_resume, m3_action_grant)', async () => {
    const { dir, db } = makeTestDb()
    const userDataPath = join(dir, 'user-data')
    const homeDir = join(dir, 'home')
    const workDir = join(dir, 'work-safe')
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    const now = 1_700_000_000_000

    try {
      // 1. capability_bundle_apply (chatless proposal)
      const bundleStore = new BotCapabilityBundleStore(db, {
        userDataPath,
        homeDir,
        now: () => now
      })
      const proposedBundle = await bundleStore.proposeCapabilityBundle({
        bundle: {
          schemaVersion: 3,
          botId: 'worker-alpha',
          routingCard: {
            summary: 'Ops worker',
            accepts: ['ops'],
            excludes: [],
            slaTier: 'routine_ops'
          },
          toolkit: {
            cliMode: 'allowlist_hooked',
            authorizedCliCommands: ['git'],
            relayMcpServers: [],
            vaultSkillIds: []
          },
          mountsAndLocks: {
            readOnlyPaths: [],
            writablePaths: [workDir],
            worktreeRepos: [],
            exclusiveResources: ['acct:demo'],
            secretGrants: []
          },
          policyAndProbes: {
            maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
            m1AllowedRpcMethods: [],
            m2AllowedRpcMethods: [],
            m3RequiresTwoPhaseGrant: true,
            verificationProbes: ['no_secret_leak']
          }
        },
        originSessionId: null
      })
      const bundleDecided = await decideSecurityApprovalRpc(
        db,
        {
          approvalId: proposedBundle.approvalId,
          decision: 'approve',
          payloadDigest: proposedBundle.payloadDigest
        },
        { caller: DESKTOP_RPC_CALLER },
        { now: () => now, userDataPath, homeDir }
      )
      expect(bundleDecided.activation).toEqual({
        kind: 'capability_bundle_apply',
        botId: 'worker-alpha'
      })
      expect(bundleStore.getActiveBundle('worker-alpha')?.botId).toBe('worker-alpha')

      // 2. standing_program_activate (chat-originated proposal)
      const programStore = new StandingProgramStore(db, { userDataPath, homeDir, now: () => now })
      const proposedProgram = await programStore.proposeStandingProgram({
        manifest: {
          schemaVersion: 1,
          programId: 'prog-watch-1',
          title: 'Daily Account Watch',
          scopeTag: 'account-ops',
          scopeKey: 'acct-demo',
          parentItemNumber: 12,
          phase: 'observe',
          observeMinDays: 7,
          defaultMandateTier: 'M2_REVERSIBLE_ROUTINE',
          mountsRef: {
            readOnlyPaths: [],
            writablePaths: [workDir],
            worktreeRepos: [],
            exclusiveResources: ['acct:demo']
          },
          ownerPrincipal: 'orca:owner',
          allowedPrincipals: ['orca:owner']
        },
        allowOwnerDirect: true,
        originSessionId: 'home-chat-1'
      })
      const listedForChat = listSecurityApprovalsRpc(db, {
        status: 'pending',
        originSessionId: 'home-chat-1'
      })
      expect(listedForChat.map((a) => a.approvalId)).toEqual([proposedProgram.approvalId])

      const progDecided = await decideSecurityApprovalRpc(
        db,
        {
          approvalId: proposedProgram.approvalId,
          decision: 'approve',
          payloadDigest: proposedProgram.payloadDigest
        },
        { caller: DESKTOP_RPC_CALLER },
        { now: () => now, userDataPath, homeDir }
      )
      expect(progDecided.activation).toEqual({
        kind: 'standing_program_activate',
        programId: 'prog-watch-1'
      })
      expect(programStore.getProgram('prog-watch-1')?.manifest.phase).toBe('observe')

      // 3. m3_action_grant with auth_challenge_resume
      acquireFencedResourceLease(db, {
        askId: 'ask-auth-1',
        dispatchId: 'dsp-auth-1',
        targetBot: 'worker-alpha',
        targetChatId: 'chat-auth-1',
        orcaSessionId: 'sess-auth-1',
        boundTurnId: 'turn-1',
        primarySurfaceKind: 'exclusive_resource',
        surfaceLockKey: 'acct:demo',
        slaTier: 'routine_ops',
        now
      })
      const frozen = await freezeLeaseForAuthChallenge(db, {
        askId: 'ask-auth-1',
        reason: 'http_401_challenge',
        channel: 'external_cli',
        originSessionId: 'sess-auth-1',
        now
      })
      const authApproval = listSecurityApprovalsRpc(db, {
        status: 'pending',
        originSessionId: 'sess-auth-1'
      })[0]!
      const resumedDecision = await decideSecurityApprovalRpc(
        db,
        {
          approvalId: frozen.approvalId,
          decision: 'approve',
          payloadDigest: authApproval.payloadDigest,
          resumeTurnId: 'turn-resumed-2'
        },
        { caller: DESKTOP_RPC_CALLER },
        { now: () => now + 1000 }
      )
      expect(resumedDecision.activation).toEqual({
        kind: 'auth_challenge_resume',
        askId: 'ask-auth-1',
        leaseEpoch: frozen.frozenEpoch + 1
      })
      expect(getWatchdogLease(db, 'ask-auth-1')?.state).toBe('active')
      expect(getWatchdogLease(db, 'ask-auth-1')?.boundTurnId).toBe('turn-resumed-2')

      // 4. m3_action_grant (standard single_api M3 grant)
      const canonicalParams = {
        targetChannelAnchor: 'slack_thread:T1:C1',
        renderedBody: 'Release v2'
      }
      const m3Digest = computeCanonicalPayloadDigest(canonicalParams)
      insertPendingSecurityApproval(db, {
        approvalId: 'apr_m3_std',
        approvalKind: 'm3_action_grant',
        targetRefId: 'dsp-m3-1',
        payloadDigest: m3Digest,
        decisionCardJson: JSON.stringify({
          grantMode: 'single_api',
          dispatchId: 'dsp-m3-1',
          askId: 'ask-m3-1',
          targetBot: 'worker-alpha',
          actionSummary: 'Announce release',
          canonicalParams
        }),
        expiresAt: now + 60_000,
        createdAt: now
      })
      const m3Decision = await decideSecurityApprovalRpc(
        db,
        { approvalId: 'apr_m3_std', decision: 'approve', payloadDigest: m3Digest },
        { caller: DESKTOP_RPC_CALLER },
        { now: () => now + 2000 }
      )
      expect(m3Decision.activation.kind).toBe('m3_action_grant')
      if (m3Decision.activation.kind === 'm3_action_grant') {
        const grant = getM3Grant(db, m3Decision.activation.grantToken)
        expect(grant?.targetBot).toBe('worker-alpha')
        expect(grant?.consumedAt).toBeNull()
      }
    } finally {
      db.close()
    }
  })

  it('HostOutboxDispatcher blocks unanchored recipients & leaked secrets, enforces M3 grant tokens, applies L0/L1/L2 gating and honors GlobalComposingState', async () => {
    const { db } = makeTestDb()
    const now = 1_700_000_000_000
    const deliveredBodies: string[] = []
    try {
      db.db
        .prepare(
          `INSERT INTO scope_anchor_bindings (
             anchor_type, anchor_key, owner_principal, allowed_principals_json,
             bound_mandate_tier, target_bot, target_chat_id, status, updated_at
           ) VALUES ('slack_thread', 'T1:C1', 'orca:owner', '["orca:owner"]', 'M2_REVERSIBLE_ROUTINE', 'bot-1', 'chat-1', 'active', '2026-12-27T00:00:00Z')`
        )
        .run()

      const dispatcher = new HostOutboxDispatcher(db, {
        deliver: (intent) => {
          deliveredBodies.push(intent.renderedBody)
        },
        now: () => now
      })

      // Unanchored recipient rejected
      const unknown = await dispatcher.submit({
        proposerSessionId: 'sess-1',
        targetChannelAnchor: 'slack_thread:T9:STRANGER',
        severity: 'L2',
        renderedBody: 'Hello stranger'
      })
      expect(unknown.intent.gateStatus).toBe('rejected_policy')
      expect(unknown.rejectedReason).toBe('unanchored_target_channel')

      // Leaked secret rejected & redacted
      const secret = await dispatcher.submit({
        proposerSessionId: 'sess-1',
        targetChannelAnchor: 'slack_thread:T1:C1',
        severity: 'L2',
        renderedBody: 'API key is sk-ant-secretvalue1234567890'
      })
      expect(secret.intent.gateStatus).toBe('rejected_policy')
      expect(secret.rejectedReason).toBe('secret_detected')
      expect(secret.intent.renderedBody).not.toContain('sk-ant-')

      // L0 suppressed, L1 coalesced
      const l0 = await dispatcher.submit({
        proposerSessionId: 'sess-1',
        targetChannelAnchor: 'slack_thread:T1:C1',
        severity: 'L0',
        renderedBody: 'Routine heartbeat ok'
      })
      expect(l0.intent.gateStatus).toBe('suppressed_l0')

      const l1 = await dispatcher.submit({
        proposerSessionId: 'sess-1',
        targetChannelAnchor: 'slack_thread:T1:C1',
        severity: 'L1',
        renderedBody: 'Background digest ready'
      })
      expect(l1.intent.gateStatus).toBe('coalesced_l1')

      // L2 deferred while user composing, flushed once composing ends
      updateGlobalComposingState({
        active: true,
        surfaces: ['chat_input'],
        lastKeystrokeAt: now,
        updatedAt: now
      })
      const deferred = await dispatcher.submit({
        proposerSessionId: 'sess-1',
        targetChannelAnchor: 'slack_thread:T1:C1',
        severity: 'L2',
        renderedBody: 'Approval needed for deploy'
      })
      expect(deferred.intent.gateStatus).toBe('queued')
      expect(deferred.deferredForComposing).toBe(true)
      expect(deliveredBodies).toEqual([])

      updateGlobalComposingState({
        active: false,
        surfaces: [],
        lastKeystrokeAt: now,
        updatedAt: now + 5000
      })
      await dispatcher.flushQueuedIntents()
      expect(deliveredBodies).toEqual(['Approval needed for deploy'])

      // Cross-channel M3 grant token succeeds once and rejects replay
      const m3Params = {
        targetChannelAnchor: 'feishu_thread:org:announce',
        renderedBody: 'Q4 ship'
      }
      const m3Digest = computeCanonicalPayloadDigest(m3Params)
      insertPendingSecurityApproval(db, {
        approvalId: 'apr_m3_outbox',
        approvalKind: 'm3_action_grant',
        targetRefId: 'dsp-outbox',
        payloadDigest: m3Digest,
        decisionCardJson: JSON.stringify({
          grantMode: 'single_api',
          dispatchId: 'dsp-outbox',
          askId: 'ask-outbox',
          targetBot: 'primary',
          actionSummary: 'Cross-channel broadcast',
          canonicalParams: m3Params
        }),
        expiresAt: now + 60_000,
        createdAt: now
      })
      const decided = await decideSecurityApprovalRpc(
        db,
        { approvalId: 'apr_m3_outbox', decision: 'approve', payloadDigest: m3Digest },
        { caller: DESKTOP_RPC_CALLER },
        { now: () => now }
      )
      const token =
        decided.activation.kind === 'm3_action_grant' ? decided.activation.grantToken : ''
      const m3Sent = await submitOutboxSendIntent(
        db,
        {
          proposerSessionId: 'sess-primary',
          targetChannelAnchor: 'feishu_thread:org:announce',
          severity: 'L2',
          renderedBody: 'Q4 ship',
          m3GrantToken: token,
          dispatchId: 'dsp-outbox',
          targetBot: 'primary'
        },
        { now: () => now }
      )
      expect(m3Sent.intent.gateStatus).toBe('delivered')
      const m3Replay = await submitOutboxSendIntent(
        db,
        {
          proposerSessionId: 'sess-primary',
          targetChannelAnchor: 'feishu_thread:org:announce',
          severity: 'L2',
          renderedBody: 'Q4 ship',
          m3GrantToken: token,
          dispatchId: 'dsp-outbox',
          targetBot: 'primary'
        },
        { now: () => now }
      )
      expect(m3Replay.intent.gateStatus).toBe('rejected_policy')
      dispatcher.dispose()
    } finally {
      db.close()
    }
  })

  it('m-r2-1: bots.capabilities.skills.mount/unmount reject SQLite-governed bots while working on unmigrated legacy bots', async () => {
    const { dir, db } = makeTestDb()
    const userDataPath = join(dir, 'user-data')
    const homeDir = join(dir, 'home')
    const governedHome = join(dir, 'bot-governed')
    const legacyHome = join(dir, 'bot-legacy')
    mkdirSync(userDataPath, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(governedHome, { recursive: true })
    mkdirSync(legacyHome, { recursive: true })

    try {
      const store = new BotCapabilityBundleStore(db, { userDataPath, homeDir })
      await store.migrateBotHomeCapabilitiesToSql({ botId: 'bot-governed', botHome: governedHome })

      const mountMethod = BOT_CAPABILITIES_SKILL_METHODS.find(
        (m) => m.name === 'bots.capabilities.skills.mount'
      )!
      const unmountMethod = BOT_CAPABILITIES_SKILL_METHODS.find(
        (m) => m.name === 'bots.capabilities.skills.unmount'
      )!

      const makeContext = (botId: string, folderPath: string) => ({
        runtime: {
          getOrchestrationDb: () => db,
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          bots: {
            assertEnabled: () => {},
            list: () => [
              {
                id: botId,
                name: botId,
                agent: 'claude',
                folder: folderPath,
                folderWorkspaceId: botId
              }
            ]
          },
          getStore: () => ({
            getBots: () => [
              {
                id: botId,
                name: botId,
                agent: 'claude',
                folder: folderPath,
                folderWorkspaceId: botId
              }
            ],
            getFolderWorkspaces: () => [{ id: botId, folderPath }]
          })
        }
      })

      await expect(
        mountMethod.handler(
          { botId: 'bot-governed', skillId: 'demo-skill' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test runtime stub covering targetBot & getOrchestrationDb.
          makeContext('bot-governed', governedHome) as never
        )
      ).rejects.toThrow(/SQLite capability bundles.*bots\.capabilities\.propose/)

      await expect(
        unmountMethod.handler(
          { botId: 'bot-governed', skillId: 'demo-skill' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test runtime stub covering targetBot & getOrchestrationDb.
          makeContext('bot-governed', governedHome) as never
        )
      ).rejects.toThrow(/SQLite capability bundles.*bots\.capabilities\.propose/)

      // Legacy bot (no SQLite bundle row) is NOT blocked by SQLite governance guard;
      // both mount and unmount bypass the SQLite guard and enter legacy vault logic.
      await expect(
        mountMethod.handler(
          { botId: 'bot-legacy', skillId: 'demo-legacy-skill' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test runtime stub covering targetBot & getOrchestrationDb.
          makeContext('bot-legacy', legacyHome) as never
        )
      ).rejects.toThrow(/skill vault|does not exist/i)

      await expect(
        unmountMethod.handler(
          { botId: 'bot-legacy', skillId: 'demo-legacy-skill' },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test runtime stub covering targetBot & getOrchestrationDb.
          makeContext('bot-legacy', legacyHome) as never
        )
      ).rejects.toThrow(/was not mounted from the skill vault/i)
    } finally {
      db.close()
    }
  })

  it('SRC-25 main-process NotificationDeliveryService suppresses desktop popups while GlobalComposingState is active', () => {
    updateGlobalComposingState({
      active: true,
      surfaces: ['terminal_pty'],
      lastKeystrokeAt: 10_000,
      updatedAt: 10_000
    })
    const deliverNative = vi.fn(() => ({ delivered: true as const }))
    const service = createNotificationDeliveryService({
      readNotificationSettings: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal notification settings test stub.
        ({
          enabled: true,
          suppressWhenFocused: false,
          mutedNotificationSourceIds: [],
          agentTaskComplete: true,
          agentNeedsInput: true,
          terminalBell: true
        }) as never,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      isAppFocused: () => false,
      setTrayAttention: () => {},
      isNotificationSupported: () => true,
      dispatchMobileNotification: null,
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: () => {},
      deliverNative,
      platform: 'win32',
      now: () => 11_000
    })
    const mainRes = service.dispatch({ source: 'agent-task-complete', worktreeId: 'ws-1' })
    expect(mainRes).toEqual({ delivered: false, reason: 'suppressed-focus' })
    expect(deliverNative).not.toHaveBeenCalled()
  })

  it('SRC-24 live installHarnessRuntimeLifecycle wires HostOutboxDispatcher auto-flush and disposes cleanly', async () => {
    const { db } = makeTestDb()
    const delivered: string[] = []
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      deliverOutboxIntent: (intent) => {
        delivered.push(intent.intentId)
      }
    })
    try {
      const dispatcher = getInstalledHostOutboxDispatcher(db)
      expect(dispatcher).not.toBeNull()

      updateGlobalComposingState({
        active: true,
        surfaces: ['chat_input'],
        lastKeystrokeAt: Date.now(),
        updatedAt: Date.now()
      })
      const deferred = await dispatcher!.submit(
        {
          proposerSessionId: 'sess-primary',
          targetChannelAnchor: 'owner_dm:primary',
          severity: 'L2',
          renderedBody: 'Deferred while typing'
        },
        { anchoredChannels: new Set(['owner_dm:primary']) }
      )
      expect(deferred.deferredForComposing).toBe(true)
      expect(delivered).toEqual([])

      // Flipping composing off triggers the live HostOutboxDispatcher listener to flush automatically.
      updateGlobalComposingState({
        active: false,
        surfaces: [],
        lastKeystrokeAt: null,
        updatedAt: Date.now()
      })
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(delivered).toEqual([deferred.intent.intentId])
    } finally {
      lifecycle.dispose()
      expect(getInstalledHostOutboxDispatcher(db)).toBeNull()
      db.close()
    }
  })
})
