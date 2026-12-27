// Adversarial regression proofs closing Wave 2A Blocker B-01 (SRC-15 / SRC-19 / SRC-32).
import { execFileSync } from 'node:child_process'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import {
  acquireFencedResourceLease,
  getWatchdogLease
} from '../../../../bots/execution-surface-provisioner'
import { nativeChatScratchFolderFor } from '../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { OrcaRuntimeWithBotSessionHost } from '../../../orca-runtime-bot-session-host'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  releaseLeaseAfterVerifiedReply,
  stageVerifyAndAnchorReplyArtifacts
} from '../../../rpc/methods/orchestration/messaging/reply-lease-release'
import {
  buildBlindEvidenceBundle,
  resolveVerifierReadOnlyPlan
} from './composable-verification-gate'
import {
  createLiveBlindVerifierRunner,
  getActiveVerifierReadOnlyMode
} from './live-blind-verifier-runner'
import {
  getRegisteredLiveBlindVerifierDispatcher,
  registerLiveBlindVerifierDispatcher,
  resolveConfiguredVerifierProviderKind,
  resolveLiveBlindVerifierRunner
} from './reply-verification-inputs'
import { runLiveReplyVerificationPipeline } from './reply-verification-lifecycle'

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function openMemoryDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  return db
}

function makeBot(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name' | 'agent'>): Bot {
  return {
    hostId: 'local',
    avatar: null,
    paused: false,
    chatSessionId: null,
    folder: overrides.id,
    folderWorkspaceId: `folder-${overrides.id}`,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    members: [],
    slack: null,
    linear: null,
    github: null,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    ...overrides
  }
}

function seedM2TaskWithLease(
  db: OrchestrationDb,
  input: { askId: string; targetBot: string; mountedResources?: Record<string, unknown> }
) {
  const run = db.createRun({
    objective: 'B-01 adversarial verification',
    coordinatorHandle: 'orca_session_id:coord-b01',
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'Apply verified patch with proof' })
  db.db.prepare("UPDATE tasks SET mandate_tier = 'M2_REVERSIBLE_ROUTINE' WHERE id = ?").run(task.id)
  const downstream = db.createTask({ runId: run.id, spec: 'Deploy after verify', deps: [task.id] })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'orca_session_id:worker-b01',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  db.updateTaskStatus(task.id, 'completed')
  const original = db.insertMessage({
    id: input.askId,
    from: 'orca_session_id:coord-b01',
    to: 'orca_session_id:worker-b01',
    subject: 'Apply patch',
    body: 'Apply verified patch with proof',
    type: 'question',
    runId: run.id
  })
  acquireFencedResourceLease(db, {
    askId: input.askId,
    dispatchId: dispatch.id,
    targetBot: input.targetBot,
    targetChatId: 'orca_session_id:worker-b01',
    orcaSessionId: 'worker-b01',
    primarySurfaceKind: 'git_worktree',
    mountedResources: input.mountedResources ?? {},
    slaTier: 'routine_ops'
  })
  return { run, task, downstream, dispatch, original }
}

afterEach(async () => {
  registerLiveBlindVerifierDispatcher(null, null)
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('Wave 2A Blocker B-01 adversarial proofs (SRC-15 / SRC-19 / SRC-32)', () => {
  it('1) fails closed when no live verifier dispatcher is registered (never rubber-stamps PASS)', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b01-unreg-')
    const memRoot = join(userData, 'memory')
    await fsp.mkdir(join(memRoot, 'scopes', 'bot-worker-u'), { recursive: true })
    await fsp.writeFile(
      join(memRoot, 'scopes', 'bot-worker-u', 'SCOPE.md'),
      '# Scope\n\n## 红线\nNEVER claim success without screenshot proof\n'
    )
    const { task, downstream } = seedM2TaskWithLease(db, {
      askId: 'ask-unreg-1',
      targetBot: 'worker-u'
    })

    registerLiveBlindVerifierDispatcher(null, null)
    const bundle = await buildBlindEvidenceBundle({
      verbatimRequest: task.spec,
      mandateTier: 'M2_REVERSIBLE_ROUTINE',
      scopeRedlines: 'NEVER claim success without screenshot proof',
      objectiveDiff: '',
      stagedArtifacts: [],
      spillDir: join(userData, 'spills')
    })
    const directRunner = resolveLiveBlindVerifierRunner('claude')
    await expect(
      directRunner({
        bundle,
        readOnlyPlan: resolveVerifierReadOnlyPlan({ providerKind: 'claude' })
      })
    ).rejects.toMatchObject({ code: 'verifier_unavailable' })

    await expect(
      runLiveReplyVerificationPipeline({
        db,
        askId: 'ask-unreg-1',
        replyBody: 'Claiming done with zero artifacts and zero diff.',
        userDataPath: userData,
        memoryRoot: memRoot
      })
    ).rejects.toMatchObject({ code: 'verifier_unavailable' })

    expect(db.getTask(task.id)?.verification_status).toBe('step1_passed')
    expect(db.getTask(task.id)?.verification_status).not.toBe('verified')
    expect(db.getTask(downstream.id)?.status).toBe('pending')
  })

  it('2) honors verifier REJECT: skips CAS, cleans staged artifacts, transcribes pitfall, keeps lease unresolved', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b01-reject-')
    const memRoot = join(userData, 'memory')
    const { task, downstream, original } = seedM2TaskWithLease(db, {
      askId: 'ask-reject-1',
      targetBot: 'worker-rej'
    })

    const deliverableSrc = join(userData, 'deliverable.md')
    await fsp.writeFile(deliverableSrc, '# Clean report\nReady for blind check.\n', 'utf8')

    registerLiveBlindVerifierDispatcher(async () => ({
      verdict: 'REJECT',
      reasons: ['Missing screenshot proof required by SCOPE.md redline.']
    }))

    const runtimeStub = Object.assign(Object.create(null), {
      bots: { botOfSession: () => null }
    })

    await expect(
      stageVerifyAndAnchorReplyArtifacts({
        runtime: runtimeStub,
        db,
        original,
        recipient: { to: 'orca_session_id:coord-b01' },
        orchestrationCaller: undefined,
        replyBody: 'Submitted deliverable for review.',
        artifacts: [{ path: deliverableSrc }],
        stateDirectory: userData,
        memoryRoot: memRoot
      })
    ).rejects.toMatchObject({ code: 'verifier_rejected' })

    // Zero CAS files & zero CAS bytes
    const casRoot = join(userData, 'deliverables-cas')
    const casEntries = await fsp.readdir(casRoot, { recursive: true }).catch(() => [])
    expect(casEntries).toHaveLength(0)

    // Staged artifacts in recipient deliverables/ were cleaned up
    const stagedDir = join(nativeChatScratchFolderFor(userData, 'coord-b01'), 'deliverables')
    const remainingStaged = await fsp.readdir(stagedDir).catch(() => [])
    expect(remainingStaged).toHaveLength(0)

    // SRC-32 verifier_rejected pitfall note transcribed
    const inboxDir = join(memRoot, 'scopes', 'bot-worker-rej', 'notes', 'inbox')
    const pitfallFiles = await fsp.readdir(inboxDir)
    expect(pitfallFiles.length).toBeGreaterThan(0)
    const pitfallText = await fsp.readFile(join(inboxDir, pitfallFiles[0]!), 'utf8')
    expect(pitfallText).toContain('verifier_rejected')
    expect(pitfallText).toContain('Missing screenshot proof')

    // Task is rejected (never verified), downstream stays pending, lease stays unresolved
    expect(db.getTask(task.id)?.verification_status).toBe('rejected')
    expect(db.getTask(downstream.id)?.status).toBe('pending')
    expect(getWatchdogLease(db, 'ask-reject-1')?.state).toBe('active')

    // Defense-in-depth: releaseLeaseAfterVerifiedReply refuses a REJECT verdict
    const refusedRelease = await releaseLeaseAfterVerifiedReply({
      db,
      askId: 'ask-reject-1',
      verdict: { verdict: 'REJECT', reasons: ['redline'] }
    })
    expect(refusedRelease.released).toBe(false)
    expect(getWatchdogLease(db, 'ask-reject-1')?.state).toBe('active')
  })

  it('3) passes real non-empty workspace git objectiveDiff into buildBlindEvidenceBundle', async () => {
    const db = openMemoryDb()
    const userData = await createTempDir('orca-b01-diff-')
    const repoDir = join(userData, 'repo')
    await fsp.mkdir(repoDir, { recursive: true })
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@orca.local'], {
      cwd: repoDir,
      stdio: 'ignore'
    })
    execFileSync('git', ['config', 'user.name', 'Orca Test'], { cwd: repoDir, stdio: 'ignore' })
    await fsp.writeFile(join(repoDir, 'feature.ts'), 'export const value = 1\n', 'utf8')
    execFileSync('git', ['add', 'feature.ts'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
    await fsp.writeFile(
      join(repoDir, 'feature.ts'),
      'export const value = 42\nexport const verified = true\n',
      'utf8'
    )

    seedM2TaskWithLease(db, {
      askId: 'ask-diff-1',
      targetBot: 'worker-diff',
      mountedResources: { worktreeRepos: [repoDir] }
    })

    let observedBundlePrompt = ''
    let observedReadOnlyMode = ''
    const result = await runLiveReplyVerificationPipeline({
      db,
      askId: 'ask-diff-1',
      replyBody: '1. Updated feature constant\n2. Verified clean diff\n',
      userDataPath: userData,
      memoryRoot: join(userData, 'memory'),
      runVerifier: async ({ bundle, readOnlyPlan }) => {
        observedBundlePrompt = bundle.prompt
        observedReadOnlyMode = readOnlyPlan.readOnlyMode
        return { verdict: 'PASS', reasons: [] }
      }
    })

    expect(result.verdict?.verdict).toBe('PASS')
    expect(observedBundlePrompt).toContain('+export const value = 42')
    expect(observedBundlePrompt).toContain('+export const verified = true')
    expect(observedBundlePrompt).not.toContain('(no diff)')
    expect(observedReadOnlyMode).toBe('look-around')
  })

  it('4) wires a real non-null read-only verifier dispatcher in OrcaRuntimeWithBotSessionHost for any configured agent', async () => {
    const db = openMemoryDb()
    const verifierBot = makeBot({
      id: 'bot-v-custom',
      name: 'Verifier',
      agent: 'codex',
      harnessRole: 'verifier'
    })
    const hostContext = Object.assign(Object.create(OrcaRuntimeWithBotSessionHost.prototype), {
      harnessLifecycleDispose: null,
      store: { getBots: () => [verifierBot], getUI: () => ({ primaryBotId: 'primary-1' }) },
      bots: {},
      botWork: {},
      lookAround: {},
      botSessionHooks: {},
      pairedBotRosters: { read: async () => [] },
      botItems: { owedCommentAttachmentUploads: () => [] },
      getOrchestrationDb: () => db
    })
    const wireStub = vi.fn(() => ({
      turnContext: { dispose: vi.fn() },
      isBotHome: () => false,
      readOnlySession: () => null,
      resolveSessionEnv: async () => ({})
    }))

    const deps = hostContext.botStructuredSessionHostDeps(() => hostContext.store, wireStub)
    expect(getRegisteredLiveBlindVerifierDispatcher()).not.toBeNull()
    expect(resolveConfiguredVerifierProviderKind()).toBe('codex')
    deps.turnContext.dispose()
    expect(getRegisteredLiveBlindVerifierDispatcher()).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 25))

    // Passive multi-agent support (zero brand filtering) + ReadOnlySessionMode + parseBlindVerifierVerdict
    const anyAgentVerifier = makeBot({
      id: 'verifier-ag',
      name: 'Verifier',
      agent: 'antigravity',
      harnessRole: 'verifier'
    })
    let capturedBotAgent = ''
    let activeReadOnlyDuringTurn: string | null = null
    let releasedSessionId = ''
    const runner = createLiveBlindVerifierRunner({
      bots: () => [anyAgentVerifier],
      startConversation: async (bot, { sessionId }) => {
        capturedBotAgent = bot.agent
        activeReadOnlyDuringTurn = getActiveVerifierReadOnlyMode(sessionId)
        return { sessionId, clientMessageId: 'msg-1', fingerprint: 'fp-1' }
      },
      watchTurns: async () => ({
        next: async () => ({
          outcome: 'success',
          message: '```json\n{"verdict":"REJECT","reasons":["Diff violates redline"]}\n```'
        }),
        dispose: () => {}
      }),
      stopTurn: async () => {},
      releaseSession: async (sessionId) => {
        releasedSessionId = sessionId
      }
    })
    const verdict = await runner({
      bundle: {
        prompt: '# Evidence\nDiff line',
        truncated: false,
        spillPath: null,
        artifactNames: []
      },
      readOnlyPlan: resolveVerifierReadOnlyPlan({
        providerKind: 'other',
        needsWorkspaceRead: true
      }),
      verifierProviderKind: 'other'
    })
    expect(capturedBotAgent).toBe('antigravity')
    expect(activeReadOnlyDuringTurn).toBe('look-around')
    expect(releasedSessionId).not.toBe('')
    expect(getActiveVerifierReadOnlyMode(releasedSessionId)).toBeNull()
    expect(verdict).toEqual({ verdict: 'REJECT', reasons: ['Diff violates redline'] })

    // Unparseable verifier output fails closed to REJECT
    const unparseableRunner = createLiveBlindVerifierRunner({
      bots: () => [anyAgentVerifier],
      startConversation: async (_bot, { sessionId }) => ({
        sessionId,
        clientMessageId: 'msg-2',
        fingerprint: 'fp-2'
      }),
      watchTurns: async () => ({
        next: async () => ({ outcome: 'success', message: 'Looks fine maybe?' }),
        dispose: () => {}
      }),
      stopTurn: async () => {},
      releaseSession: async () => {}
    })
    const unparseableVerdict = await unparseableRunner({
      bundle: { prompt: '# Evidence', truncated: false, spillPath: null, artifactNames: [] },
      readOnlyPlan: resolveVerifierReadOnlyPlan({ providerKind: 'other' }),
      verifierProviderKind: 'other'
    })
    expect(unparseableVerdict.verdict).toBe('REJECT')
  })
})
