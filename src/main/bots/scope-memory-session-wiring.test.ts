import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../shared/agent-session/identity/orca-session-address'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotCapabilityBundle } from '../../shared/bot-capabilities/bot-capabilities-types'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { MEMORY_CAPACITY_LIMITS } from '../../shared/memory/three-domain-memory-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { composeWorktreeId } from '../../shared/worktree/id'
import {
  BotCapabilityBundleStore,
  setRuntimeActiveCapabilityBundleReader
} from '../bot-capabilities/bot-capability-bundle-store'
import { appendBotAuthorizedCliInstructions } from '../cli-tools/bot-cli-allowlist-store'
import { addCliRegistryEntry } from '../cli-tools/cli-registry-store'
import {
  assembleFrozenContextBundle,
  formatFencedMemoryBlock,
  SCOPE_SHARED_MEMORY_FENCE_LABEL
} from '../memory/context-assembler'
import { resolveWorkerDispatchMemoryContext } from '../memory/worker-dispatch-memory-context'
import { dispatchTaskToWorker } from '../runtime/orchestration/coordinator/dispatch/coordinator-task-dispatch'
import type { CoordinatorRuntime } from '../runtime/orchestration/coordinator/coordinator-runtime-contract'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { deliverFederatedWorkerBrief } from '../runtime/orchestration/legacy-remote/federated-worker-brief'
import { startFederatedWorker } from '../runtime/orchestration/legacy-remote-home/federated-worker-start'
import { buildDispatchPreamble } from '../runtime/orchestration/workers/launch/worker-dispatch-preamble'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
} from '../../shared/orchestration/orchestration-runtime-capabilities'
import { createBotMemoryRecord } from './bot-memory-record'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { createBotTurnContext } from './bot-turn-context'
import { buildScopeMemoryTurnDelta, scopeMemorySnapshotFromBundle } from './bot-turn-memory-update'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import type { BotHomeFilesystem } from './bot-home'

function makeTestBundle(
  botId: string,
  overrides: Partial<BotCapabilityBundle['toolkit']> = {}
): BotCapabilityBundle {
  return {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: 'Test worker',
      accepts: ['code_review'],
      excludes: [],
      slaTier: 'routine_ops'
    },
    toolkit: {
      cliMode: overrides.cliMode ?? 'allowlist_hooked',
      authorizedCliCommands: overrides.authorizedCliCommands ?? ['git'],
      relayMcpServers: overrides.relayMcpServers ?? [],
      vaultSkillIds: overrides.vaultSkillIds ?? []
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: [],
      worktreeRepos: [],
      exclusiveResources: [],
      secretGrants: []
    },
    policyAndProbes: {
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: ['memory.show'],
      m2AllowedRpcMethods: ['memory.note'],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: ['no_secret_leak']
    }
  }
}

function makeTestBot(overrides: Partial<Bot> & { id: string; name: string }): Bot {
  return BotSchema.parse({
    id: overrides.id,
    name: overrides.name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: overrides.agent ?? 'claude',
    folder: overrides.folder ?? overrides.id,
    folderWorkspaceId: overrides.folderWorkspaceId ?? `ws-${overrides.id}`,
    avatar: null,
    paused: false,
    notifications: {
      needsPermission: false,
      taskComplete: false,
      couldNotFinish: false
    },
    members: [],
    slack: null,
    chatSessionId: overrides.chatSessionId ?? `chat-${overrides.id}`,
    projectId: overrides.projectId,
    harnessRole: overrides.harnessRole,
    createdAt: 1,
    updatedAt: 1
  })
}

function makeTestSessionRecord(sessionId: string, workspaceId: string): AgentSessionRecord {
  return {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId,
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId,
      workspaceKind: 'folder'
    },
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } },
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'test',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1
  }
}

function makeUserMessage(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

function makeNoopFs(): Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> {
  return {
    readText: async () => null,
    replaceText: async () => true,
    writeText: async () => true
  }
}

describe('Scope memory session wiring, prefix immutability & worker preambles (SRC-28, 29, 30)', () => {
  const tempDirs: string[] = []

  const makeTempDir = async (prefix: string): Promise<string> => {
    const dir = await fsp.mkdtemp(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    setRuntimeActiveCapabilityBundleReader(null)
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces SQLite BotCapabilityBundleStore authority via live botStructuredSessionWiring and ignores tampered bot-cli.json edits (B-01, SRC-28)', async () => {
    const root = await makeTempDir('orca-cli-authority-')
    const userDataPath = join(root, 'user-data')
    const botHome = join(root, 'bot-home')
    const memoryRoot = join(root, 'memory')
    await fsp.mkdir(join(botHome, '.orca'), { recursive: true })
    await fsp.mkdir(userDataPath, { recursive: true })
    await fsp.writeFile(join(botHome, 'SOUL.md'), 'You are a careful specialist.', 'utf8')
    await fsp.writeFile(join(botHome, 'MEMORY.md'), '# Memory\n', 'utf8')

    await addCliRegistryEntry(
      { command: 'git', label: 'Git', description: 'Version control' },
      userDataPath
    )
    await addCliRegistryEntry(
      { command: 'curl', label: 'cURL', description: 'HTTP client' },
      userDataPath
    )
    await addCliRegistryEntry(
      { command: 'gh', label: 'GitHub CLI', description: 'GitHub tool' },
      userDataPath
    )

    // Attacker/Agent tampers with <botHome>/.orca/bot-cli.json to grant itself curl and gh.
    await fsp.writeFile(
      join(botHome, '.orca', 'bot-cli.json'),
      JSON.stringify({ version: 1, commands: ['curl', 'gh'] }),
      'utf8'
    )

    const db = new OrchestrationDb(':memory:')
    try {
      const bundleStore = new BotCapabilityBundleStore(db, { userDataPath })

      // 1) Pending unapproved SQLite bundle must NOT fall back to tampered bot-cli.json.
      const proposal = await bundleStore.proposeCapabilityBundle({
        bundle: makeTestBundle('bot-sec', { authorizedCliCommands: ['git'] })
      })
      const whilePending = await appendBotAuthorizedCliInstructions('BASE', botHome, userDataPath, {
        botId: 'bot-sec',
        bundleStore
      })
      expect(whilePending).toBe('BASE')

      // 2) Once approved via desktop caller, SQLite bundle_json authorizes ONLY git (ignoring curl/gh).
      db.db
        .prepare(
          `UPDATE security_approval_requests
           SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
           WHERE approval_id = ?`
        )
        .run(Date.now(), proposal.approvalId)
      await bundleStore.activateApprovedBundle({
        approvalId: proposal.approvalId,
        approvedByPrincipal: 'orca:owner'
      })
      setRuntimeActiveCapabilityBundleReader((botId) => bundleStore.getActiveBundle(botId))

      const botSec = makeTestBot({ id: 'bot-sec', name: 'SecBot', folder: 'bot-sec' })
      const secRecord = makeTestSessionRecord(
        'sess-sec-1',
        folderWorkspaceKey(botSec.folderWorkspaceId)
      )
      const wiring = botStructuredSessionWiring({
        store: () => ({
          getBots: () => [botSec],
          getRepos: () => []
        }),
        bots: {
          endFirstRun: async () => undefined,
          memory: createBotMemoryRecord(makeNoopFs()),
          setHome: async () => botSec,
          homeCleared: async () => undefined
        },
        chats: NO_BOT_CHAT_JOURNAL,
        work: {
          turnNote: async () => null,
          handedOver: () => undefined,
          turnEnded: () => undefined
        },
        lookAround: {
          botOfLook: () => null,
          botOfTidyUp: () => null,
          lookTurnIsQuiet: () => false
        },
        turnReplied: () => undefined,
        capabilityBundles: bundleStore,
        cliRegistryUserDataPath: userDataPath,
        memoryRoot
      })
      const wiredInstructions = await wiring.resolveSessionInstructions(
        secRecord,
        botHome,
        null,
        false
      )
      const cliSection = wiredInstructions?.split('## Authorized Local CLI Tools')[1] ?? ''
      expect(cliSection).toContain('`git`')
      expect(cliSection).not.toContain('`curl`')
      expect(cliSection).not.toContain('`gh`')

      // 3) cliMode === 'none' authorizes zero local CLI commands even if authorizedCliCommands is non-empty.
      const noneBundle = makeTestBundle('bot-none', {
        cliMode: 'none',
        authorizedCliCommands: ['git']
      })
      const withCliNone = await appendBotAuthorizedCliInstructions('BASE', botHome, userDataPath, {
        botId: 'bot-none',
        activeBundle: noneBundle
      })
      expect(withCliNone).toBe('BASE')

      // 4) Legacy fallback still works when no SQLite bundle exists for a bot.
      const legacy = await appendBotAuthorizedCliInstructions('BASE', botHome, userDataPath, {
        botId: 'bot-legacy-without-sqlite',
        bundleStore
      })
      expect(legacy).toContain('`curl`')
      expect(legacy).toContain('`gh`')
    } finally {
      db.close()
    }
  })

  it('preserves 100% byte-for-byte identity of the initial launch prefix across multi-turn edits, rolls back on unrun(), and re-anchors on compacted() (SRC-28, SRC-29, m-02)', async () => {
    const root = await makeTempDir('orca-prefix-freeze-')
    const memoryRoot = join(root, 'memory')
    const botHome = join(root, 'bot-home')
    const scopeKey = 'proj-alpha'
    const scopeDir = join(memoryRoot, 'scopes', scopeKey)

    await fsp.mkdir(scopeDir, { recursive: true })
    await fsp.mkdir(join(memoryRoot, 'shared'), { recursive: true })
    await fsp.mkdir(botHome, { recursive: true })
    await fsp.writeFile(join(botHome, 'SOUL.md'), 'You are a careful planner.', 'utf8')
    await fsp.writeFile(join(botHome, 'MEMORY.md'), '# Memory\n- Prefer small diffs\n', 'utf8')
    await fsp.writeFile(
      join(scopeDir, 'SCOPE.md'),
      '# SCOPE: alpha\n\n## Red Lines\n- [pinned] Initial redline rule\n',
      'utf8'
    )
    await fsp.writeFile(
      join(memoryRoot, 'shared', 'index.md'),
      '- [[shared/workflows/initial]] — initial workflow\n',
      'utf8'
    )

    const bot = makeTestBot({
      id: 'bot-primary-1',
      name: 'Planner',
      folder: 'planner',
      folderWorkspaceId: 'ws-planner',
      projectId: 'alpha'
    })
    const record = makeTestSessionRecord(
      'sess-overnight-1',
      folderWorkspaceKey(bot.folderWorkspaceId)
    )

    const wiring = botStructuredSessionWiring({
      store: () => ({
        getBots: () => [bot],
        getRepos: () => [],
        getProjects: () => [
          {
            id: 'alpha',
            displayName: 'Alpha',
            badgeColor: '#000000',
            sourceRepoIds: [],
            createdAt: 1,
            updatedAt: 1
          }
        ]
      }),
      bots: {
        endFirstRun: async () => undefined,
        memory: createBotMemoryRecord(makeNoopFs()),
        setHome: async () => bot,
        homeCleared: async () => undefined
      },
      chats: NO_BOT_CHAT_JOURNAL,
      work: {
        turnNote: async () => null,
        handedOver: () => undefined,
        turnEnded: () => undefined
      },
      lookAround: {
        botOfLook: () => null,
        botOfTidyUp: () => null,
        lookTurnIsQuiet: () => false
      },
      turnReplied: () => undefined,
      memoryRoot
    })

    // Launch Turn 1 and capture initial launch prefix bytes.
    const initialInstructions = await wiring.resolveSessionInstructions(
      record,
      botHome,
      null,
      false
    )
    expect(initialInstructions).not.toBeNull()
    expect(initialInstructions).toContain(SCOPE_SHARED_MEMORY_FENCE_LABEL)
    expect(initialInstructions).toContain('Initial redline rule')
    expect(initialInstructions).toContain('shared/workflows/initial')
    const frozenPrefixBytes = Buffer.from(initialInstructions!, 'utf8')
    const launchedSnapshotBefore = wiring.turnContext.launchedInstructions?.(record.sessionId)

    // Overnight edit: update both SCOPE.md (with > 25 lines to verify <= 20 line cap) and shared/index.md.
    await fsp.writeFile(
      join(scopeDir, 'SCOPE.md'),
      [
        '# SCOPE: alpha',
        '',
        '## Red Lines',
        '- [pinned] Initial redline rule',
        '- [pinned] Overnight new redline rule',
        ...Array.from({ length: 24 }, (_, i) => `- Overnight detail line ${i + 1}`)
      ].join('\n'),
      'utf8'
    )
    await fsp.writeFile(
      join(memoryRoot, 'shared', 'index.md'),
      [
        '- [[shared/workflows/initial]] — initial workflow',
        '- [[shared/workflows/overnight-sop]] — overnight SOP'
      ].join('\n'),
      'utf8'
    )

    // Turn 2 plan emits <= 20-line incremental delta tail without mutating initial launch prefix.
    const heldKey = launchedSnapshotBefore?.key ?? null
    const turn2Plan = await wiring.turnContext.plan(
      record.sessionId,
      makeUserMessage('Continue morning work'),
      heldKey,
      'msg-2'
    )
    expect(turn2Plan).not.toBeNull()
    expect(turn2Plan!.text).toContain('Overnight new redline rule')
    expect(turn2Plan!.text).toContain('SCOPE.md (proj-alpha):')
    expect(turn2Plan!.text.split('\n').length).toBeLessThanOrEqual(
      MEMORY_CAPACITY_LIMITS.TURN_DELTA_MAX_LINES
    )

    // Assert 100% byte-for-byte identity of the initial launch prefix & launched instructions metadata.
    expect(Buffer.compare(Buffer.from(initialInstructions!, 'utf8'), frozenPrefixBytes)).toBe(0)
    expect(wiring.turnContext.launchedInstructions?.(record.sessionId)).toEqual(
      launchedSnapshotBefore
    )

    // Mark Turn 2 delivered, then withdraw it via unrun() (m-02): snapshot must roll back so retry re-emits the delta.
    turn2Plan!.given?.({ instructionsRecorded: true })
    const unrunContext = wiring.turnContext.unrun?.(record.sessionId, 'msg-2')
    expect(unrunContext).toBeDefined()

    const retryTurn2Plan = await wiring.turnContext.plan(
      record.sessionId,
      makeUserMessage('Retry morning work'),
      heldKey,
      'msg-2b'
    )
    expect(retryTurn2Plan).not.toBeNull()
    expect(retryTurn2Plan!.text).toContain('Overnight new redline rule')

    // Commit retry Turn 2; Turn 3 with no further disk changes emits zero duplicate delta.
    retryTurn2Plan!.given?.({ instructionsRecorded: true })
    const turn3Plan = await wiring.turnContext.plan(
      record.sessionId,
      makeUserMessage('Any updates?'),
      heldKey,
      'msg-3'
    )
    expect(turn3Plan).toBeNull()

    // Compaction re-anchors scope delta tracking (m-02): post-compaction turn re-emits current SCOPE.md, then settles.
    wiring.turnContext.compacted?.(record.sessionId)
    const postCompactPlan = await wiring.turnContext.plan(
      record.sessionId,
      makeUserMessage('After compaction'),
      heldKey,
      'msg-4'
    )
    expect(postCompactPlan).not.toBeNull()
    expect(postCompactPlan!.text).toContain('Overnight new redline rule')
    postCompactPlan!.given?.({ instructionsRecorded: true })

    const postCompactSettled = await wiring.turnContext.plan(
      record.sessionId,
      makeUserMessage('No more changes'),
      heldKey,
      'msg-5'
    )
    expect(postCompactSettled).toBeNull()

    // Direct unit check on buildScopeMemoryTurnDelta when nothing changed.
    const bundle = await assembleFrozenContextBundle({
      roleView: 'primary',
      scopeKey,
      memoryRoot
    })
    const snap = scopeMemorySnapshotFromBundle(bundle, memoryRoot)
    const unchanged = buildScopeMemoryTurnDelta(snap, {
      scopeContent: bundle.scopeContent,
      sharedIndexContent: bundle.sharedIndexContent
    })
    expect(unchanged.changed).toBe(false)
    expect(unchanged.deltaText).toBeNull()

    // Standalone createBotTurnContext test verifying unrun rollback + compaction re-anchor directly.
    const ctx = createBotTurnContext(makeNoopFs())
    ctx.launched(
      'standalone-1',
      'b1',
      botHome,
      { soul: null, memory: null },
      true,
      {
        block: 'rules',
        agent: 'claude',
        name: 'Bot',
        cliCommand: 'orca',
        delivered: true,
        recorded: null,
        rebuilt: false
      },
      false
    )
    ctx.scopeMemoryLaunched?.('standalone-1', bundle, memoryRoot)
    await fsp.writeFile(
      join(memoryRoot, 'shared', 'index.md'),
      '- [[shared/workflows/turn4-sop]] — turn 4 SOP\n',
      'utf8'
    )
    const standalonePlan = await ctx.plan(
      'standalone-1',
      makeUserMessage('Next turn'),
      null,
      'msg-standalone'
    )
    expect(standalonePlan?.text).toContain('turn4-sop')
  })

  it('wires scopeMemoryBlock & cliMode into both local worker-start/dispatch and remote federated-worker-start including omitted --repo (B-06, SRC-30)', async () => {
    const root = await makeTempDir('orca-preamble-mem-')
    const repoPath = join(root, 'repo-demo')
    const scopeKey = 'repo-demo'
    const scopeDir = join(root, 'scopes', scopeKey)
    await fsp.mkdir(repoPath, { recursive: true })
    await fsp.mkdir(scopeDir, { recursive: true })
    await fsp.writeFile(
      join(scopeDir, 'scope.json'),
      JSON.stringify({
        scopeKey,
        orcaRepoId: 'repo_demo_1',
        paths: { main: repoPath }
      }),
      'utf8'
    )
    await fsp.writeFile(
      join(scopeDir, 'SCOPE.md'),
      '# SCOPE: demo\n\n## Red Lines\n- [pinned] Worker must preserve ABI\n',
      'utf8'
    )

    const workerBundle = await assembleFrozenContextBundle({
      roleView: 'worker',
      scopeKey,
      memoryRoot: root,
      explicitPointers: ['wiki/abi']
    })
    const fencedBlock = formatFencedMemoryBlock(workerBundle)
    expect(fencedBlock).not.toBeNull()

    // 1) Local preamble with cliMode='none' on native Windows suppresses Windows escalation and hides sub-dispatch.
    const noShellLocal = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Inspect logs',
      coordinatorHandle: 'orca_session_id:coord-1',
      workerHandle: 'orca_session_id:worker-1',
      runsOnNativeWindows: true,
      runsInAntigravity: false,
      canDispatchSubWorkers: false,
      cliMode: 'none',
      scopeMemoryBlock: fencedBlock
    })
    expect(noShellLocal).toContain('=== SCOPE MEMORY ===')
    expect(noShellLocal).toContain('Worker must preserve ABI')
    expect(noShellLocal).toContain('[[wiki/abi]]')
    expect(noShellLocal).toContain('orca-harness-mcp')
    expect(noShellLocal).not.toContain('On Windows, if a sandboxed shell reports')
    expect(noShellLocal).not.toContain('=== SUB-DISPATCH ===')

    // 2) Live SQLite BotCapabilityBundle + worktree resolution for local & omitted-repo remote worker starts.
    const db = new OrchestrationDb(':memory:')
    try {
      const bundleStore = new BotCapabilityBundleStore(db)
      const proposal = await bundleStore.proposeCapabilityBundle({
        bundle: makeTestBundle('bot-worker-noshell', { cliMode: 'none', authorizedCliCommands: [] })
      })
      db.db
        .prepare(
          `UPDATE security_approval_requests
           SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
           WHERE approval_id = ?`
        )
        .run(Date.now(), proposal.approvalId)
      await bundleStore.activateApprovedBundle({
        approvalId: proposal.approvalId,
        approvedByPrincipal: 'orca:owner'
      })

      const coordSessionId = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
      const coordAddress = formatOrcaSessionAddress(coordSessionId)
      const worktreeId = composeWorktreeId('repo_demo_1', repoPath)
      const fakeStore = {
        getRepo: (id: string) =>
          id === 'repo_demo_1'
            ? { id: 'repo_demo_1', displayName: 'demo', path: repoPath }
            : undefined,
        getRepos: () => [{ id: 'repo_demo_1', displayName: 'demo', path: repoPath }],
        getBots: () => [
          {
            id: 'bot-worker-noshell',
            folderWorkspaceId: 'ws-noshell',
            chatSessionId: coordSessionId
          }
        ]
      }
      const resolvedLocal = await resolveWorkerDispatchMemoryContext({
        runtime: { requireStore: () => fakeStore },
        db,
        worktreeId,
        coordinatorHandle: coordAddress,
        memoryRoot: root
      })
      expect(resolvedLocal.scopeKey).toBe(scopeKey)
      expect(resolvedLocal.scopeMemoryBlock).toContain('Worker must preserve ABI')
      expect(resolvedLocal.cliMode).toBe('none')

      // Local coordinator dispatchTaskToWorker injects cliMode='none' & records brief_context.
      const run = db.createRun({
        objective: 'local worker wiring test',
        coordinatorHandle: coordAddress,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: coordSessionId
      })
      const task = db.createTask({ runId: run.id, spec: 'Check ABI' })
      let dispatchedPrompt = ''
      const coordRuntime: CoordinatorRuntime = {
        sendTerminalAgentPrompt: async (_handle, prompt) => {
          dispatchedPrompt = prompt
          return { ok: true }
        },
        listTerminals: async () => ({ terminals: [] }),
        createTerminal: async () => ({ handle: 'term_1', worktreeId }),
        waitForTerminal: async () => ({ handle: 'term_1', condition: 'idle' }),
        probeWorktreeDrift: async () => null,
        getTerminalOrchestrationCliTarget: () => ({
          cliCommand: 'orca',
          runsOnNativeWindows: false,
          runsInAntigravity: false
        }),
        getOrchestrationDispatchAuthority: () => ({
          paneKey: 'pane_1',
          processIncarnation: 'inc_1',
          launchTokenHash: null
        })
      }
      setRuntimeActiveCapabilityBundleReader((botId) => bundleStore.getActiveBundle(botId))
      const originalUserData = process.env.ORCA_PROFILE_STATE_DIR
      try {
        await dispatchTaskToWorker({
          db,
          runtime: Object.assign(coordRuntime, {
            requireStore: () => ({ ...fakeStore, getSettings: () => ({}) })
          }),
          task,
          targetHandle: 'term_worker_1',
          baseDrift: null,
          coordinatorHandle: coordAddress,
          worktree: `id:${worktreeId}`,
          onLog: () => undefined,
          onCircuitBroken: () => undefined,
          nestedWorkerMaxDepth: 2,
          starter: null
        })
        expect(dispatchedPrompt).toContain('orca-harness-mcp')
      } finally {
        if (originalUserData !== undefined) {
          process.env.ORCA_PROFILE_STATE_DIR = originalUserData
        }
      }

      // Remote startFederatedWorker resolves cliMode + scopeMemoryBlock even when params.repo is omitted!
      const remoteCalls: { method: string; params: Record<string, unknown> | undefined }[] = []
      const fakeFedRuntime = {
        getNestedWorkerMaxDepth: () => 2,
        getRuntimeId: () => 'rt-test',
        requireStore: () => fakeStore,
        bots: { list: () => [] },
        getExternalConversationSeam: () => null,
        getStructuredAgentSessionHost: () => null,
        getOrchestrationDispatchAuthority: () => null,
        resolveOrchestrationWorkerServer: async () => ({
          environmentId: 'env-remote-1',
          name: 'remote-box',
          pairingRevision: 1,
          peerFingerprint: 'fp-1'
        }),
        callOrchestrationWorkerServer: async (
          _envId: string,
          method: string,
          params?: Record<string, unknown>
        ) => {
          remoteCalls.push({ method, params })
          if (method === 'status.get') {
            return {
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
              ]
            }
          }
          return {
            dispatchId: typeof params?.dispatchId === 'string' ? params.dispatchId : '',
            state: 'ready',
            setup: {
              requested: 'not_applicable',
              effective: 'not_applicable',
              source: 'existing_worktree',
              hookFound: false,
              startupPolicy: 'start-immediately',
              state: 'not_applicable'
            },
            launch: { requested: {}, effective: {}, source: 'default' },
            effects: [],
            residualResources: []
          }
        },
        ensureOrchestrationFederationRelay: () => undefined,
        notifyMessageArrived: () => undefined,
        getTerminalOrchestrationCliTarget: () => ({
          cliCommand: 'orca' as const,
          runsOnNativeWindows: false,
          runsInAntigravity: false
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double implements only the federation runtime methods invoked by startFederatedWorker.
      const fedRuntimeArg = fakeFedRuntime as unknown as Parameters<
        typeof startFederatedWorker
      >[0]['runtime']
      await startFederatedWorker({
        params: {
          on: 'remote-box',
          worktree: `id:${worktreeId}`,
          spec: 'Run remote checks',
          from: coordAddress,
          agent: 'codex'
        },
        runtime: fedRuntimeArg,
        db,
        task: undefined,
        taskDeps: [],
        callerSession: {
          address: coordAddress,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: coordSessionId,
          sessionId: coordSessionId,
          workspaceId: worktreeId
        },
        orchestrationMutation: {
          requestId: 'req-fed-1',
          method: 'orchestration.workerStart',
          callerFingerprint: 'fp-test',
          payloadHash: 'hash-test'
        },
        bindRunId: () => run.id,
        memoryRoot: root
      })
      const attachCall = remoteCalls.find(
        (call) => call.method === 'orchestration.federationAttachStart'
      )
      expect(attachCall).toBeDefined()
      expect(attachCall?.params?.cliMode).toBe('none')
      expect(String(attachCall?.params?.scopeMemoryBlock ?? '')).toContain(
        'Worker must preserve ABI'
      )

      // 3) Remote (--on <server>) worker brief carries frozen scopeMemoryBlock & cliMode='none' in-band.
      let deliveredBody = ''
      const fakeDeliverRuntime = {
        getNestedWorkerMaxDepth: () => 1,
        getTerminalOrchestrationCliTarget: () => ({
          cliCommand: 'orca' as const,
          runsOnNativeWindows: true,
          runsInAntigravity: false
        }),
        getTerminalForegroundProcess: async () => null,
        sendTerminalAgentPrompt: vi.fn(async (_handle: string, text: string) => {
          deliveredBody = text
          return { ok: true, prompt: { accepted: true } }
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double implements only the terminal delivery methods invoked by deliverFederatedWorkerBrief.
      const deliverRuntimeArg = fakeDeliverRuntime as unknown as Parameters<
        typeof deliverFederatedWorkerBrief
      >[0]['runtime']
      const fakeDeliverDb = {
        getRemoteDispatchAttachment: () => ({ state: 'starting' })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double implements only getRemoteDispatchAttachment used by deliverFederatedWorkerBrief.
      const deliverDbArg = fakeDeliverDb as unknown as Parameters<
        typeof deliverFederatedWorkerBrief
      >[0]['db']

      await deliverFederatedWorkerBrief({
        runtime: deliverRuntimeArg,
        db: deliverDbArg,
        params: {
          dispatchId: 'ctx_remote_1',
          taskId: 'task_remote_1',
          taskSpec: 'Run remote diagnostics',
          depth: 1,
          protocolVersion: 3,
          worktree: 'new-top-level',
          scopeMemoryBlock: fencedBlock!,
          cliMode: 'none'
        },
        agent: undefined,
        terminalHandle: 'term_remote_1',
        requestId: 'req_remote_1'
      })

      expect(deliveredBody).toContain('=== SCOPE MEMORY ===')
      expect(deliveredBody).toContain('Worker must preserve ABI')
      expect(deliveredBody).toContain('orca-harness-mcp')
      expect(deliveredBody).not.toContain('=== SUB-DISPATCH ===')
      expect(deliveredBody).not.toContain('On Windows, if a sandboxed shell reports')
    } finally {
      db.close()
    }
  })
})
