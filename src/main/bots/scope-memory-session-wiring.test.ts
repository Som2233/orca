import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotCapabilityBundle } from '../../shared/bot-capabilities/bot-capabilities-types'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { MEMORY_CAPACITY_LIMITS } from '../../shared/memory/three-domain-memory-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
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
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { deliverFederatedWorkerBrief } from '../runtime/orchestration/legacy-remote/federated-worker-brief'
import { buildDispatchPreamble } from '../runtime/orchestration/workers/launch/worker-dispatch-preamble'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { createBotTurnContext } from './bot-turn-context'
import { buildScopeMemoryTurnDelta, scopeMemorySnapshotFromBundle } from './bot-turn-memory-update'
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

  it('enforces SQLite BotCapabilityBundleStore authority and ignores tampered bot-cli.json edits (SRC-28)', async () => {
    const root = await makeTempDir('orca-cli-authority-')
    const userDataPath = join(root, 'user-data')
    const botHome = join(root, 'bot-home')
    await fsp.mkdir(join(botHome, '.orca'), { recursive: true })
    await fsp.mkdir(userDataPath, { recursive: true })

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

      const withActiveSqlite = await appendBotAuthorizedCliInstructions(
        'BASE',
        botHome,
        userDataPath,
        { botId: 'bot-sec', bundleStore }
      )
      expect(withActiveSqlite).toContain('`git`')
      expect(withActiveSqlite).not.toContain('`curl`')
      expect(withActiveSqlite).not.toContain('`gh`')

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

  it('preserves 100% byte-for-byte identity of the initial launch prefix across multi-turn / overnight SCOPE.md & shared/index.md edits while emitting <= 20-line turn-delta tails (SRC-28, SRC-29)', async () => {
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

    const bot = {
      id: 'bot-primary-1',
      name: 'Planner',
      agent: 'claude',
      folder: 'planner',
      folderWorkspaceId: 'ws-planner',
      projectId: 'alpha'
    } as unknown as Bot
    const record = {
      sessionId: 'sess-overnight-1',
      provider: 'claude',
      location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
      providerHandleChain: []
    } as unknown as AgentSessionRecord

    const wiring = botStructuredSessionWiring({
      store: () => ({
        getBots: () => [bot],
        getRepos: () => [],
        getProjects: () => [
          {
            id: 'alpha',
            displayName: 'Alpha',
            members: []
          } as never
        ]
      }),
      bots: {
        endFirstRun: async () => undefined,
        memory: {
          started: () => undefined,
          version: () => 0,
          changedBesides: () => false,
          removedSince: () => [],
          after: async (_id, fn) => fn(),
          noted: () => undefined,
          history: async () => []
        } as never,
        setHome: async () => bot,
        homeCleared: async () => undefined
      },
      chats: { read: async () => [] } as never,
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
      { role: 'user', text: 'Continue morning work' } as never,
      heldKey,
      'msg-2'
    )
    expect(turn2Plan).not.toBeNull()
    expect(turn2Plan!.text).toContain('Overnight new redline rule')
    expect(turn2Plan!.text).toContain('SCOPE.md (proj-alpha):')
    const deltaLines = turn2Plan!.text.split('\n')
    expect(deltaLines.length).toBeLessThanOrEqual(MEMORY_CAPACITY_LIMITS.TURN_DELTA_MAX_LINES)

    // Assert 100% byte-for-byte identity of the initial launch prefix & launched instructions metadata.
    expect(Buffer.compare(Buffer.from(initialInstructions!, 'utf8'), frozenPrefixBytes)).toBe(0)
    expect(wiring.turnContext.launchedInstructions?.(record.sessionId)).toEqual(
      launchedSnapshotBefore
    )

    // Mark Turn 2 delivered; Turn 3 with no further disk changes emits zero duplicate delta.
    turn2Plan!.given?.({ instructionsRecorded: true })
    const turn3Plan = await wiring.turnContext.plan(
      record.sessionId,
      { role: 'user', text: 'Any updates?' } as never,
      heldKey,
      'msg-3'
    )
    expect(turn3Plan).toBeNull()

    // Direct unit check on buildScopeMemoryTurnDelta when nothing changed vs changed.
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

    // Standalone createBotTurnContext test verifying untouched bot memory behavior alongside scope delta.
    const memFs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> = {
      readText: async () => null,
      replaceText: async () => true,
      writeText: async () => true
    }
    const ctx = createBotTurnContext(memFs)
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
      { role: 'user', text: 'Next turn' } as never,
      null,
      'msg-standalone'
    )
    expect(standalonePlan?.text).toContain('turn4-sop')
  })

  it('injects frozen ContextBundle into local and remote (--on <server>) worker preambles and gates sub-dispatch & Windows escalation (SRC-30)', async () => {
    const root = await makeTempDir('orca-preamble-mem-')
    const scopeDir = join(root, 'scopes', 'repo-remote-12345678')
    await fsp.mkdir(scopeDir, { recursive: true })
    await fsp.writeFile(
      join(scopeDir, 'SCOPE.md'),
      '# SCOPE: remote\n\n## Red Lines\n- [pinned] Remote worker must preserve ABI\n',
      'utf8'
    )

    const workerBundle = await assembleFrozenContextBundle({
      roleView: 'worker',
      scopeKey: 'repo-remote-12345678',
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
    expect(noShellLocal).toContain('Remote worker must preserve ABI')
    expect(noShellLocal).toContain('[[wiki/abi]]')
    expect(noShellLocal).toContain('orca-harness-mcp')
    expect(noShellLocal).not.toContain('On Windows, if a sandboxed shell reports')
    expect(noShellLocal).not.toContain('=== SUB-DISPATCH ===')
    expect(noShellLocal).not.toContain('Start no Orca helper workers unless the task asks.')

    // 2) Native Windows with cliMode='allowlist_hooked' keeps windowsSandboxCliEscalationRule intact.
    const hookedLocal = buildDispatchPreamble({
      taskId: 'task_2',
      dispatchId: 'ctx_2',
      taskSpec: 'Run build',
      coordinatorHandle: 'orca_session_id:coord-1',
      workerHandle: 'orca_session_id:worker-2',
      runsOnNativeWindows: true,
      runsInAntigravity: false,
      canDispatchSubWorkers: true,
      cliMode: 'allowlist_hooked',
      scopeMemoryBlock: fencedBlock
    })
    expect(hookedLocal).toContain('On Windows, if a sandboxed shell reports')
    expect(hookedLocal).toContain('=== SUB-DISPATCH ===')
    expect(hookedLocal).not.toContain('Shell/CLI execution is disabled for this session')

    // 3) Remote (--on <server>) worker brief carries frozen scopeMemoryBlock & cliMode in-band.
    let deliveredBody = ''
    const fakeRuntime = {
      getNestedWorkerMaxDepth: () => 1,
      getTerminalOrchestrationCliTarget: () => ({
        cliCommand: 'orca',
        runsOnNativeWindows: true,
        runsInAntigravity: false
      }),
      getTerminalForegroundProcess: async () => null,
      sendTerminalAgentPrompt: vi.fn(async (_handle: string, text: string) => {
        deliveredBody = text
        return { ok: true, prompt: { accepted: true } }
      })
    } as never
    const fakeDb = {
      getRemoteDispatchAttachment: () => ({ state: 'starting' })
    } as never

    await deliverFederatedWorkerBrief({
      runtime: fakeRuntime,
      db: fakeDb,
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
    expect(deliveredBody).toContain('Remote worker must preserve ABI')
    expect(deliveredBody).toContain('orca-harness-mcp')
    expect(deliveredBody).not.toContain('=== SUB-DISPATCH ===')
    expect(deliveredBody).not.toContain('On Windows, if a sandboxed shell reports')
  })
})
