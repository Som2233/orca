// Adversarial verification tests for Wave 2A blind-audit remediations (B-01..B-04, M-01..M-06, m-01..m-03).
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  answerAgentToolPluginHooks,
  EXTERNAL_WEB_TOOL_PATTERN
} from '../../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import { computeCanonicalPayloadDigest } from '../../../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../../../bot-capabilities/security-approval-verification'
import { inspectBotItemCloseGuard } from '../../../bots/bot-item-close-guard'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY_24H } from '../../../bots/bot-item-waiting-check-back'
import { botItemChangeMail } from '../../../bots/bot-items-mail-text'
import { prepareCrossBotDispatchSurface } from '../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  acquireFencedResourceLease,
  getWatchdogLease
} from '../../../bots/execution-surface-provisioner'
import { StandingProgramStore } from '../../../bots/standing-program-store'
import { hasSuspiciousShellInjectionArg } from '../../../bots/tool-relay/authorized-cli-executor'
import {
  BotToolRelay,
  botToolRelay,
  setRelayHarnessMcpEndpoint
} from '../../../bots/tool-relay/bot-tool-relay'
import { relayHarnessMcpUrl } from '../../../bots/tool-relay/bot-tool-relay-grants'
import { sessionMcpLaunchTools } from '../../../mcp-servers/session-mcp-launch'
import { runComposableStep1Probes } from '../../orchestration/coordinator/verification/composable-verification-gate'
import { runLiveReplyVerificationPipeline } from '../../orchestration/coordinator/verification/reply-verification-lifecycle'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { freezeLeaseForAuthChallenge } from '../../orchestration/workers/turn-stops/auth-challenge-guard'
import {
  installHarnessRuntimeLifecycle,
  probeRuntimeLeaseLiveness,
  resumeRuntimeAuthChallengeLease
} from '../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { defineMethod, type RpcRequest } from '../core'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { executeMemoryNoteRpc } from '../methods/bots-memory'
import {
  anchorStagedReplyArtifactsToCas,
  cleanupUnverifiedStagedArtifacts,
  stageReplyArtifacts
} from '../methods/orchestration/messaging/reply-artifacts'
import {
  clearSessionCallerTokenRegistry,
  consumeM3ApiOrUiStep,
  issueM3Grant,
  issueSessionCallerToken,
  ORCA_SESSION_CALLER_TOKEN_ENV
} from './mandate-gateway-guard'
import { enforceRpcDispatcherMandateGateway } from './rpc-dispatcher-mandate-guard'

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []
const relays: BotToolRelay[] = []
const disposers: (() => void)[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function readNested(value: unknown, path: readonly string[]): unknown {
  let cur: unknown = value
  for (const key of path) {
    if (typeof cur !== 'object' || cur === null || !(key in cur)) {
      return undefined
    }
    cur = Reflect.get(cur, key)
  }
  return cur
}

function createMinimalRuntimeForDispatcher(db: OrchestrationDb): OrcaRuntimeService {
  const stub = {
    getRuntimeId: () => 'rt-b01',
    getOrchestrationDb: () => db,
    bots: {
      enabled: () => true,
      botOfSession: (sid: string) => (sid === 'sess-b01' ? { id: 'bot-m1' } : null)
    }
  }
  return Object.assign(Object.create(null), stub)
}

function createMinimalRuntimeForMemory(
  db: OrchestrationDb
): Pick<OrcaRuntimeService, 'getOrchestrationDb'> {
  return { getOrchestrationDb: () => db }
}

function openMemoryDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  return db
}

function approveSecurityRequest(db: OrchestrationDb, approvalId: string): void {
  db.db
    .prepare(
      `UPDATE security_approval_requests
       SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
       WHERE approval_id = ?`
    )
    .run(Date.now(), approvalId)
}

async function seedBundle(
  db: OrchestrationDb,
  userData: string,
  botId: string,
  options?: {
    cliMode?: 'none' | 'allowlist_hooked' | 'isolated_workspace_shell'
    maxMandateTier?: 'M1_READ_AND_REPORT' | 'M2_REVERSIBLE_ROUTINE' | 'M3_HIGH_IMPACT_GATED'
    orcaBrowserProfiles?: string[]
  }
) {
  const store = new BotCapabilityBundleStore(db, { userDataPath: userData })
  const bundle: BotCapabilityBundle = {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: `${botId} summary`,
      accepts: ['ops'],
      excludes: [],
      slaTier: 'routine_ops'
    },
    toolkit: {
      cliMode: options?.cliMode ?? 'allowlist_hooked',
      authorizedCliCommands: [],
      relayMcpServers: [],
      vaultSkillIds: []
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: [],
      worktreeRepos: [],
      exclusiveResources: [],
      secretGrants: [],
      orcaBrowserProfiles: options?.orcaBrowserProfiles ?? []
    },
    policyAndProbes: {
      maxMandateTier: options?.maxMandateTier ?? 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: ['no_secret_leak']
    }
  }
  const proposed = await store.proposeCapabilityBundle({ bundle })
  approveSecurityRequest(db, proposed.approvalId)
  return store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
}

afterEach(async () => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  setRelayHarnessMcpEndpoint(botToolRelay, null)
  clearSessionCallerTokenRegistry()
  for (const relay of relays.splice(0)) {
    relay.close()
  }
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('Wave 2A blind-audit remediation adversarial proofs (B-01..B-04, M-01..M-06, m-01..m-03)', () => {
  it('B-01: preserves envelope sessionCallerToken across Zod parsing, fails closed when omitted, and reads context in bots-memory', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b01-')
    const memRoot = join(userData, 'memory')
    await seedBundle(db, userData, 'bot-m1', { maxMandateTier: 'M1_READ_AND_REPORT' })
    await seedBundle(db, userData, 'bot-router', { maxMandateTier: 'M2_REVERSIBLE_ROUTINE' })

    const issued = issueSessionCallerToken({
      orcaSessionId: 'sess-b01',
      processIncarnation: 'inc-b01',
      botId: 'bot-m1'
    })
    acquireFencedResourceLease(db, {
      askId: 'ask-b01',
      dispatchId: 'dsp-b01',
      targetBot: 'bot-m1',
      targetChatId: 'orca_session_id:sess-b01',
      orcaSessionId: 'sess-b01',
      boundProcessIncarnation: 'inc-b01',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['res:one'],
      slaTier: 'routine_ops'
    })

    // Zod schema strips unknown fields from params, yet envelope sessionCallerToken survives and blocks M1 browser.goto!
    const gotoHandler = vi.fn(async () => ({ ok: true }))
    const postOwnerHandler = vi.fn(async () => ({ ok: true }))
    const dispatcher = new RpcDispatcher({
      runtime: createMinimalRuntimeForDispatcher(db),
      methods: [
        defineMethod({
          name: 'browser.goto',
          permission: 'workspace',
          share: 'not-shared',
          params: z.object({ url: z.string() }),
          handler: gotoHandler
        }),
        defineMethod({
          name: 'connector.postOwner',
          permission: 'workspace',
          share: 'not-shared',
          params: z.object({ botId: z.string(), text: z.string() }),
          handler: postOwnerHandler
        })
      ]
    })

    // (a) Valid envelope token survives Zod strip and enforces M1 mandate_denied on browser.goto
    const m1Blocked = await dispatcher.dispatch({
      id: 'req-1',
      authToken: 'local',
      method: 'browser.goto',
      params: { url: 'https://example.com' },
      sessionCallerToken: issued.token
    } satisfies RpcRequest)
    expect(m1Blocked.ok).toBe(false)
    expect(gotoHandler).not.toHaveBeenCalled()

    // (b) Omitting/stripping sessionCallerToken on a session with an issued token / active lease fails closed!
    const strippedBypass = await dispatcher.dispatch({
      id: 'req-2',
      authToken: 'local',
      method: 'browser.goto',
      params: { url: 'https://example.com' },
      orchestrationCompatibilityEvidence: { agentSessionId: 'sess-b01' }
    } satisfies RpcRequest)
    expect(strippedBypass.ok).toBe(false)
    expect(gotoHandler).not.toHaveBeenCalled()

    // (c) Non-leased harness-bundled bot attempting direct connector.postOwner is blocked!
    const directPost = await dispatcher.dispatch({
      id: 'req-3',
      authToken: 'local',
      method: 'connector.postOwner',
      params: { botId: 'bot-router', text: 'bypass' }
    } satisfies RpcRequest)
    expect(directPost.ok).toBe(false)
    expect(postOwnerHandler).not.toHaveBeenCalled()

    // (d) bots-memory.ts reads context.sessionCallerToken, NEVER main-process process.env
    const prevEnv = process.env[ORCA_SESSION_CALLER_TOKEN_ENV]
    try {
      process.env[ORCA_SESSION_CALLER_TOKEN_ENV] = issued.token
      await expect(
        executeMemoryNoteRpc(
          {
            scope: 'bot-m1',
            kind: 'convention',
            body: 'Routine engineering note for identity test',
            callerSessionId: 'sess-b01'
          },
          {
            runtime: createMinimalRuntimeForMemory(db),
            caller: LOCAL_CLI_RPC_CALLER,
            orchestrationCaller: undefined,
            sessionCallerToken: undefined
          },
          { memoryRoot: memRoot }
        )
      ).rejects.toThrow(/unverified callerSessionId/i)

      const accepted = await executeMemoryNoteRpc(
        {
          scope: 'bot-m1',
          kind: 'convention',
          body: 'Routine engineering note authenticated via envelope',
          callerSessionId: 'sess-b01'
        },
        {
          runtime: createMinimalRuntimeForMemory(db),
          caller: LOCAL_CLI_RPC_CALLER,
          orchestrationCaller: undefined,
          sessionCallerToken: issued.token
        },
        { memoryRoot: memRoot }
      )
      expect(accepted.notePath).toContain('inbox')
    } finally {
      if (prevEnv === undefined) {
        delete process.env[ORCA_SESSION_CALLER_TOKEN_ENV]
      } else {
        process.env[ORCA_SESSION_CALLER_TOKEN_ENV] = prevEnv
      }
    }
  })

  it('B-02: wires real live orca-harness-mcp handlers, per-bot browser gating, fail-closed token, and session MCP launch', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b02-')
    const memRoot = join(userData, 'memory')
    await fsp.mkdir(join(memRoot, 'shared'), { recursive: true })
    await fsp.writeFile(
      join(memRoot, 'shared', 'index.md'),
      '# Shared Memory\nReal entry: alpha-42\n'
    )

    await seedBundle(db, userData, 'bot-browser', {
      cliMode: 'none',
      orcaBrowserProfiles: ['profile-ops']
    })
    await seedBundle(db, userData, 'bot-nobrowser', {
      cliMode: 'allowlist_hooked',
      orcaBrowserProfiles: []
    })

    const lifecycle = installHarnessRuntimeLifecycle(db, {
      userDataPath: userData,
      memoryRoot: memRoot,
      mountToolRelay: true,
      runBrowserTool: async (toolName) => ({ ok: true, ranTool: toolName })
    })
    disposers.push(lifecycle.dispose)

    const tokenBrowser = issueSessionCallerToken({
      orcaSessionId: 'sess-browser',
      processIncarnation: 'inc-browser',
      botId: 'bot-browser'
    })
    const tokenNoBrowser = issueSessionCallerToken({
      orcaSessionId: 'sess-nobrowser',
      processIncarnation: 'inc-nobrowser',
      botId: 'bot-nobrowser'
    })

    // Mounted live endpoint serves real three-domain memory search (not fake { hits: [] } stub!)
    const grantB = await botToolRelay.grant('bot-browser', { bot: userData })
    const grantNoB = await botToolRelay.grant('bot-nobrowser', { bot: userData })
    const url = relayHarnessMcpUrl(grantB.origin)

    const callMcp = async (
      bearer: string,
      id: number,
      name: string,
      args: Record<string, unknown>,
      callerHeaders: Record<string, string> = {}
    ): Promise<unknown> => {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          ...callerHeaders
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
      return resp.json()
    }

    const searchJson = await callMcp(
      grantB.token,
      1,
      'orca_memory_search',
      { scope: 'shared', query: 'alpha-42' },
      { 'x-orca-session-caller-token': tokenBrowser.token, 'x-orca-session-id': 'sess-browser' }
    )
    const matches = readNested(searchJson, ['result', 'structuredContent', 'matches'])
    expect(Array.isArray(matches) ? matches.length : 0).toBeGreaterThan(0)

    // Missing x-orca-session-caller-token fails closed with invalid_caller_token
    const missingTokenJson = await callMcp(grantB.token, 2, 'orca_memory_status', {})
    expect(readNested(missingTokenJson, ['error', 'data', 'errorCode'])).toBe(
      'invalid_caller_token'
    )

    // Per-bot browser gating: bot-nobrowser cannot call orca_browser_snapshot, bot-browser can!
    const deniedJson = await callMcp(
      grantNoB.token,
      3,
      'orca_browser_snapshot',
      {},
      {
        'x-orca-session-caller-token': tokenNoBrowser.token,
        'x-orca-session-id': 'sess-nobrowser'
      }
    )
    expect(readNested(deniedJson, ['error', 'data', 'errorCode'])).toBe('mandate_denied')

    const allowedJson = await callMcp(
      grantB.token,
      4,
      'orca_browser_snapshot',
      {},
      { 'x-orca-session-caller-token': tokenBrowser.token, 'x-orca-session-id': 'sess-browser' }
    )
    expect(readNested(allowedJson, ['result', 'structuredContent', 'ranTool'])).toBe(
      'orca_browser_snapshot'
    )

    // sessionMcpLaunchTools injects orca-harness-mcp for cliMode: 'none' / 'allowlist_hooked' bots
    const relay = new BotToolRelay(async () => new Response('{}', { status: 200 }))
    relays.push(relay)
    const { tools } = await sessionMcpLaunchTools(
      { id: 'bot-browser', hostMcpServers: false },
      { sessionId: 'sess-browser', provider: 'codex', location: { workspaceId: 'ws-1' } },
      userData,
      {
        relay,
        harnessMcp: {
          enabled: true,
          sessionId: 'sess-browser',
          callerToken: tokenBrowser.token
        }
      }
    )
    const harnessEntry = tools.servers.find((s) => s.name === 'orca-harness-mcp')
    expect(harnessEntry).toBeDefined()
    expect(harnessEntry && 'url' in harnessEntry ? harnessEntry.url : '').toContain(
      '/harness-mcp/mcp'
    )
    expect(
      harnessEntry && 'url' in harnessEntry
        ? harnessEntry.headers?.['x-orca-session-caller-token']
        : ''
    ).toBe(tokenBrowser.token)
  })

  it('B-03 & M-03: blocks secret artifact before deliverables-cas, loads real SCOPE.md redlines, runs M2+ verifier, and unlocks DAG deps', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b03-')
    const memRoot = join(userData, 'memory')
    await fsp.mkdir(join(memRoot, 'scopes', 'bot-worker-v'), { recursive: true })
    await fsp.writeFile(
      join(memRoot, 'scopes', 'bot-worker-v', 'SCOPE.md'),
      '# Scope\n\n## 红线\n- Never leak customer API keys\n- Always attach verification receipt\n'
    )
    await seedBundle(db, userData, 'worker-v', { maxMandateTier: 'M2_REVERSIBLE_ROUTINE' })

    // (a) Secret-bearing artifact rejected at Step 1 MUST NEVER be persisted to deliverables-cas
    const run = db.createRun({
      objective: 'B-03 test',
      coordinatorHandle: 'coord-1',
      coordinatorPaneKey: null
    })
    const upstream = db.createTask({
      runId: run.id,
      spec: 'Generate clean report'
    })
    db.db
      .prepare("UPDATE tasks SET mandate_tier = 'M2_REVERSIBLE_ROUTINE' WHERE id = ?")
      .run(upstream.id)
    const downstream = db.createTask({
      runId: run.id,
      spec: 'Publish verified report',
      deps: [upstream.id]
    })
    const dispatch = db.createDispatchContext({
      taskId: upstream.id,
      assigneeHandle: 'orca_session_id:sess-v',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    db.updateTaskStatus(upstream.id, 'completed')
    expect(db.getTask(downstream.id)?.status).toBe('pending')

    acquireFencedResourceLease(db, {
      askId: 'ask-secret',
      dispatchId: dispatch.id,
      targetBot: 'worker-v',
      targetChatId: 'orca_session_id:sess-v',
      orcaSessionId: 'sess-v',
      primarySurfaceKind: 'multi_mount_fs',
      slaTier: 'routine_ops'
    })

    const secretSource = join(userData, 'leaked.md')
    await fsp.writeFile(secretSource, 'token=ghp_1234567890abcdef1234567890abcdef1234\n')
    const stagedSecret = await stageReplyArtifacts({
      artifacts: [{ path: secretSource }],
      recipientSessionId: 'coord-chat',
      stateDirectory: userData,
      anchorToCas: false
    })
    await expect(
      runLiveReplyVerificationPipeline({
        db,
        askId: 'ask-secret',
        replyBody: 'Attached report.',
        recipientSessionId: 'coord-chat',
        stagedArtifacts: stagedSecret,
        userDataPath: userData,
        memoryRoot: memRoot
      })
    ).rejects.toThrow(/Step 1 verification probes/i)
    await cleanupUnverifiedStagedArtifacts({
      stagedArtifacts: stagedSecret,
      recipientSessionId: 'coord-chat',
      stateDirectory: userData
    })
    const casEntries = await fsp.readdir(join(userData, 'deliverables-cas')).catch(() => [])
    expect(casEntries).toHaveLength(0)

    // (b) Clean artifact passes Step 1 -> anchors to CAS -> M2+ blind verifier receives real SCOPE.md redlines -> transitions to verified & unlocks downstream DAG dep!
    const cleanSource = join(userData, 'clean.md')
    await fsp.writeFile(cleanSource, '# Report\nAll checks clean.\n')
    const stagedClean = await stageReplyArtifacts({
      artifacts: [{ path: cleanSource }],
      recipientSessionId: 'coord-chat',
      stateDirectory: userData,
      anchorToCas: false
    })
    let observedPrompt = ''
    const outcome = await runLiveReplyVerificationPipeline({
      db,
      askId: 'ask-secret',
      replyBody: '1. Inspect staging\n2. Produce verified summary\n',
      recipientSessionId: 'coord-chat',
      stagedArtifacts: stagedClean,
      userDataPath: userData,
      memoryRoot: memRoot,
      runVerifier: async ({ bundle }) => {
        observedPrompt = bundle.prompt
        return { verdict: 'PASS', reasons: [] }
      }
    })
    await anchorStagedReplyArtifactsToCas({
      stagedArtifacts: stagedClean,
      recipientSessionId: 'coord-chat',
      stateDirectory: userData
    })
    expect(outcome.verificationRan).toBe(true)
    expect(outcome.verdict?.verdict).toBe('PASS')
    expect(observedPrompt).toContain('Never leak customer API keys')
    expect(db.getTask(upstream.id)?.verification_status).toBe('verified')
    expect(db.getTask(downstream.id)?.status).toBe('ready')
    const casAfterPass = await fsp.readdir(join(userData, 'deliverables-cas'))
    expect(casAfterPass).toContain(stagedClean[0]!.sha256)
  })

  it('B-04 & M-01: wires live tool-hook failures to recordCommandFailure, real interruptTurn, real probeLiveness, and manifest slaOverrideMs', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b04-')
    await seedBundle(db, userData, 'worker-wd')

    // M-01: StandingProgramManifest slaOverrideMs honored in prepareCrossBotDispatchSurface
    const progStore = new StandingProgramStore(db, { userDataPath: userData })
    const proposedProg = await progStore.proposeStandingProgram({
      allowOwnerDirect: true,
      manifest: {
        schemaVersion: 1,
        programId: 'prog-sla',
        title: 'SLA Override Program',
        scopeTag: 'ops',
        scopeKey: 'bot-worker-wd',
        mountsRef: {
          readOnlyPaths: [],
          writablePaths: [],
          worktreeRepos: [],
          exclusiveResources: []
        },
        parentItemNumber: 1,
        phase: 'active',
        defaultMandateTier: 'M2_REVERSIBLE_ROUTINE',
        observeMinDays: 1,
        slaOverrideMs: 77_000,
        ownerPrincipal: 'orca:owner',
        allowedPrincipals: ['orca:owner']
      }
    })
    approveSecurityRequest(db, proposedProg.approvalId)
    await progStore.activateApprovedProgram({ approvalId: proposedProg.approvalId })
    db.db
      .prepare(
        `INSERT INTO scope_anchor_bindings
         (anchor_type, anchor_key, program_id, scope_key, owner_principal, allowed_principals_json,
          bound_mandate_tier, target_bot, target_chat_id, status, updated_at)
         VALUES ('bot_item', 'anchor-sla', 'prog-sla', 'bot-worker-wd', 'orca:owner', '["orca:owner"]',
                 'M2_REVERSIBLE_ROUTINE', 'worker-wd', 'orca_session_id:sess-wd', 'active', '2026-12-27T00:00:00Z')`
      )
      .run()
    const token = issueSessionCallerToken({
      orcaSessionId: 'sess-wd',
      processIncarnation: 'inc-wd-unique',
      botId: 'worker-wd'
    })
    expect(token.binding.processIncarnation).toBe('inc-wd-unique')

    const prepared = await prepareCrossBotDispatchSurface({
      db,
      askId: 'ask-wd-1',
      targetBotId: 'worker-wd',
      anchorKey: 'anchor-sla',
      body: 'Run checks',
      pathOptions: { userDataPath: userData }
    })
    const lease = prepared.acquireLease('orca_session_id:sess-wd')
    expect(lease.boundProcessIncarnation).toBe('inc-wd-unique')
    expect(lease.slaDeadlineAt - lease.heartbeatAt).toBe(77_000)

    // B-04: real probeRuntimeLeaseLiveness distinguishes live, exited, unverifiable
    expect(
      probeRuntimeLeaseLiveness(lease, {
        hostOverride: {
          hasSession: () => true,
          publishedWork: () => ({ activeTurn: { turnId: 't-1' } }),
          readStatusSummary: () => ({ status: 'working' })
        }
      })
    ).toBe('live')
    expect(
      probeRuntimeLeaseLiveness(lease, {
        hostOverride: {
          hasSession: () => true,
          publishedWork: () => ({ activeTurn: null }),
          readStatusSummary: () => ({ status: 'idle' })
        }
      })
    ).toBe('exited')
    expect(probeRuntimeLeaseLiveness(lease, { hostOverride: null })).toBe('unverifiable')

    // B-04: live tool-after failure events reach watchdog.recordCommandFailure and trigger real interruptTurn
    const interrupted: string[] = []
    db.db
      .prepare(
        `UPDATE cross_bot_watchdog_leases SET pane_key = 'pane-wd' WHERE ask_id = 'ask-wd-1'`
      )
      .run()
    const lifecycle = installHarnessRuntimeLifecycle(db, {
      mountToolRelay: false,
      userDataPath: userData,
      memoryRoot: join(userData, 'memory'),
      computeDiffFingerprint: async () => 'same-diff-fp',
      interruptTurn: (target) => interrupted.push(target)
    })
    disposers.push(lifecycle.dispose)

    for (let i = 0; i < 3; i += 1) {
      await answerAgentToolPluginHooks(
        'claude',
        {
          payload: {
            tool_name: 'Bash',
            tool_input: { command: 'pnpm test foo.test.ts' },
            error: 'AssertionError'
          }
        },
        {},
        { paneKey: 'pane-wd', worktreeId: undefined, hookEventName: 'PostToolUseFailure' }
      )
      await new Promise((r) => setTimeout(r, 15))
    }
    expect(interrupted).toEqual(['orca_session_id:sess-wd'])
    expect(getWatchdogLease(db, 'ask-wd-1')?.state).toBe('interrupted')
  })

  it('M-02, M-04, M-05, M-06, m-01..m-03: enforces M3 handoff/origin, WebFetch/WebSearch taint, default pitfall scope, primary-chat close guard, shell/interpreter guards, and 24h check-back', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-minors-')
    const memRoot = join(userData, 'memory')

    // M-02: single_api checkout_handoff_to_human + bounded_ui_lease omitted currentOrigin fail closed
    const params = { amount: 100 }
    const digest = computeCanonicalPayloadDigest(params)
    const approveM3 = (approvalId: string): void => {
      insertPendingSecurityApproval(db, {
        approvalId,
        approvalKind: 'm3_action_grant',
        targetRefId: 'dsp-m3',
        payloadDigest: digest,
        decisionCardJson: '{}',
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now()
      })
      approveSecurityRequest(db, approvalId)
    }
    approveM3('apr-m3-api')
    const singleGrant = issueM3Grant(db, {
      approvalId: 'apr-m3-api',
      grantMode: 'single_api',
      dispatchId: 'dsp-m3',
      askId: 'ask-m3',
      targetBot: 'bot-fin',
      canonicalParams: params,
      actionSummary: 'Pay invoice',
      approvedByPrincipal: 'owner:desktop',
      finalCommitGate: 'checkout_handoff_to_human'
    })
    expect(() =>
      consumeM3ApiOrUiStep(db, {
        grantToken: singleGrant.grantToken,
        dispatchId: 'dsp-m3',
        targetBot: 'bot-fin',
        canonicalParams: params,
        actionClass: 'payment'
      })
    ).toThrow(/checkout_handoff_to_human/i)

    approveM3('apr-m3-ui')
    const uiGrant = issueM3Grant(db, {
      approvalId: 'apr-m3-ui',
      grantMode: 'bounded_ui_lease',
      dispatchId: 'dsp-m3',
      askId: 'ask-m3',
      targetBot: 'bot-fin',
      canonicalParams: params,
      actionSummary: 'Portal edit',
      approvedByPrincipal: 'owner:desktop',
      allowedOrigins: ['https://portal.example.com'],
      maxWriteOps: 3
    })
    expect(() =>
      consumeM3ApiOrUiStep(db, {
        grantToken: uiGrant.grantToken,
        dispatchId: 'dsp-m3',
        targetBot: 'bot-fin',
        currentOrigin: ''
      })
    ).toThrow(/requires currentOrigin/i)

    // M-04: CamelCase WebFetch / WebSearch match EXTERNAL_WEB_TOOL_PATTERN
    expect(EXTERNAL_WEB_TOOL_PATTERN.test('WebFetch')).toBe(true)
    expect(EXTERNAL_WEB_TOOL_PATTERN.test('WebSearch')).toBe(true)

    // M-05 & M-04: freezeLeaseForAuthChallenge defaults scopeKey and transcribes pitfall; resumeRuntimeAuthChallengeLease increments epoch
    acquireFencedResourceLease(db, {
      askId: 'ask-auth-default',
      dispatchId: null,
      targetBot: 'ops-bot',
      targetChatId: 'orca_session_id:sess-ops',
      orcaSessionId: 'sess-ops',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:1'],
      slaTier: 'routine_ops'
    })
    const frozen = await freezeLeaseForAuthChallenge(db, {
      askId: 'ask-auth-default',
      reason: 'http_401_challenge',
      channel: 'connector_gateway',
      memoryRoot: memRoot
    })
    const pitfallFiles = await fsp.readdir(join(memRoot, 'scopes', 'bot-ops-bot', 'notes', 'inbox'))
    expect(pitfallFiles.length).toBeGreaterThan(0)
    const resumed = resumeRuntimeAuthChallengeLease(db, {
      askId: 'ask-auth-default',
      newTurnId: 'turn-resumed-2'
    })
    expect(resumed.state).toBe('active')
    expect(resumed.leaseEpoch).toBe(frozen.frozenEpoch + 1)

    // M-06: primary-chat cross-bot ask (dispatch_id IS NULL) blocks BotItem close even with zero raw links
    const run = db.createRun({
      objective: 'Item close test',
      coordinatorHandle: 'coord-2',
      coordinatorPaneKey: null
    })
    const askMessage = db.insertMessage({
      from: 'orca_session_id:primary',
      to: 'orca_session_id:sess-ops',
      subject: 'Ask for item',
      body: 'Please check',
      runId: run.id,
      payload: JSON.stringify({ item: 'item-uid-primary-1' })
    })
    acquireFencedResourceLease(db, {
      askId: askMessage.id,
      dispatchId: null,
      targetBot: 'ops-bot',
      targetChatId: 'orca_session_id:sess-ops',
      primarySurfaceKind: 'chat_only',
      slaTier: 'light'
    })
    const closeGuard = await inspectBotItemCloseGuard(
      [],
      async () => null,
      Date.now,
      undefined,
      db,
      'item-uid-primary-1'
    )
    expect(closeGuard.openWork.pendingAsks?.map((a) => a.askId)).toContain(askMessage.id)

    // m-01: shell metacharacter injection guard rejects unspaced variants & Windows env expansion
    for (const malicious of [';whoami', 'foo&&calc', 'foo|findstr', 'a\nwhoami', '%COMSPEC%']) {
      expect(hasSuspiciousShellInjectionArg([malicious])).toBe(true)
    }

    // m-02: isWaitingCheckBack recognizes check_back_24h
    const mail = botItemChangeMail([
      {
        item: {
          uid: 'i1',
          number: 1,
          ownerBotId: 'bot-a',
          assigneeKind: null,
          reassignEvent: null,
          chatId: 'chat-a',
          source: { kind: 'chat', title: null },
          madeBy: null,
          actsForAccounts: null,
          programId: null,
          scopeKey: null,
          title: 'Wait item',
          description: null,
          doneMeans: null,
          status: 'waiting',
          questionEvent: null,
          waitEvent: 1,
          closeNote: null,
          snoozedUntil: null,
          version: 1,
          lastEventId: 1,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1,
          closedAt: null
        },
        event: {
          id: 1,
          itemUid: 'i1',
          kind: 'commented',
          actor: { kind: 'orca', why: BOT_ITEM_WAITING_CHECK_BACK_WHY_24H },
          data: { body: '24h check-back' },
          createdAt: Date.now()
        }
      }
    ])
    expect(mail?.body).toContain('has waited 24 hours')

    // m-03: runVaultSkillCheckScriptProbe rejects non-allowlisted spec.program
    const scriptsDir = join(userData, 'control-plane', 'scripts')
    await fsp.mkdir(scriptsDir, { recursive: true })
    const scriptPath = join(scriptsDir, 'check.demo.mjs')
    await fsp.writeFile(scriptPath, 'process.exit(0)\n')
    const probeRes = await runComposableStep1Probes({
      probes: ['vault_skill_check_script'],
      replyBody: 'ok',
      userDataPath: userData,
      vaultSkillCheckScript: { scriptPath, program: 'cmd.exe' }
    })
    expect(probeRes.passed).toBe(false)
    expect(probeRes.remediations[0]?.code).toBe('unapproved_check_script_interpreter')

    // Also verify enforceRpcDispatcherMandateGateway doesn't throw for non-bundled legacy call
    expect(() =>
      enforceRpcDispatcherMandateGateway({ getOrchestrationDb: () => db }, 'status.get', {})
    ).not.toThrow()
  })
})
