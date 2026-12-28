import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { BotCapabilityBundle } from '../../../../../../shared/bot-capabilities/bot-capabilities-types'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { BotCapabilityBundleStore } from '../../../../../bot-capabilities/bot-capability-bundle-store'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { copyNativeChatScratchFolder } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder-copy'
import { nativeChatVisualRevision } from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
import { Store } from '../../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { acquireFencedResourceLease } from '../../../../../bots/execution-surface-provisioner'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { defineMethod, notShared, sharedByBot } from '../../../core'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken
} from '../../../dispatch/caller-session-token-registry'
import { RpcDispatcher } from '../../../dispatcher'
import { FILE_METHODS } from '../../files/files'
import { STRUCTURED_AGENT_SESSION_VISUAL_METHODS } from './structured-agent-session-visual'
import {
  call as callStructured,
  clearStructuredHostStub,
  dispatcher as structuredDispatcher,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'

import {
  SESSION,
  STRUCTURED_CLIENT,
  STRUCTURED_MOBILE_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

type CallClient = Parameters<typeof callStructured>[2]

function call(method: string, params: unknown, client: CallClient) {
  return callStructured(
    method,
    params,
    client,
    {
      ensureStructuredAgentSessionHost: async () => {},
      readAgentWorkspaceSet: async (botId: string) =>
        botId === 'b1'
          ? {
              homeKey: 'folder:b1-home',
              keys: new Set(['folder:b1-home', 'worktree:workspace-1']),
              repoIds: new Set(),
              groupIds: new Set()
            }
          : null
    },
    STRUCTURED_AGENT_SESSION_VISUAL_METHODS
  )
}

let stateDirectory: string
vi.mock('../../../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => stateDirectory
}))
let records: Map<string, AgentSessionRecord>
let clearedFromBySession: Map<string, string[]>
let openOrchestrationDbs: OrchestrationDb[] = []

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), 'orca-visual-rpc-'))
  records = new Map([
    [SESSION, agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION }))]
  ])
  clearedFromBySession = new Map()
  openOrchestrationDbs = []
  setStructuredAgentSessionHost(
    Object.assign(hostStub(), {
      deps: {
        store: {
          getConversation: (id: string) => {
            const found = records.get(id)
            return found ? agentSessionConversationView(found) : null
          },
          listClearedFrom: (id: string) => clearedFromBySession.get(id) ?? []
        }
      }
    })
  )
})

afterEach(async () => {
  clearSessionCallerTokenRegistry()
  for (const db of openOrchestrationDbs.splice(0)) {
    db.close()
  }
  clearStructuredHostStub()
  await closeTestStores()
  await rm(stateDirectory, { recursive: true, force: true, maxRetries: 3 })
})

async function writeVisual(name: string, html: string): Promise<void> {
  const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, name), html)
}

describe('agentSession.readVisual', () => {
  it('serves the folder a visual names as a file root, and nothing outside it', async () => {
    await writeVisual('chart.html', 'a')
    const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
    // Same suffix but inside the authorized root, so only the selector's exact match refuses it.
    const foreign = nativeChatScratchFolderFor(join(folder, 'nested'), SESSION)
    await Promise.all([mkdir(foreign, { recursive: true }), mkdir(join(stateDirectory, 'out'))])
    await writeFile(join(foreign, 'x.html'), 'x')
    await writeFile(join(stateDirectory, 'out', 'x.html'), 'x')
    await symlink(join(stateDirectory, 'out'), join(folder, 'out'), 'junction')
    const path = join(folder, 'chart.html')
    const visual = { sessionId: SESSION, file: 'chart.html' }
    const readVisual = (params: { knownRevision?: string }) =>
      call('agentSession.readVisual', { ...visual, ...params }, STRUCTURED_CLIENT)
    expect(await readVisual({})).toMatchObject({ result: { html: 'a', path } })
    const knownRevision = nativeChatVisualRevision(Buffer.from('a'))
    expect(await readVisual({ knownRevision })).toMatchObject({ result: { unchanged: true, path } })
    const dataFile = join(stateDirectory, 'db', 'data.json')
    const runtime = new OrcaRuntimeService(createSqliteTestStore(Store, { dataFile }))
    const files = (method: string, worktree: string, relativePath: string, extra = {}) =>
      new RpcDispatcher({ runtime, methods: FILE_METHODS }).dispatch({
        id: 'r',
        authToken: 't',
        method,
        params: { worktree, relativePath, ...extra }
      })
    const root = `path:${folder}`
    const write = { content: 'b', expectedExecutionHostId: 'local' }
    expect(await files('files.write', root, 'chart.html', write)).toMatchObject({ ok: true })
    const read = await files('files.read', root, 'chart.html')
    expect(read).toMatchObject({ result: { content: 'b' } })
    const preview = { entryRelativePath: 'chart.html', implicitRootRelativePath: null }
    const docPreview = { ...preview, authorizedRootRelativePaths: [] }
    const previewed = await files('files.readDocPreview', root, 'chart.html', docPreview)
    expect(previewed).toMatchObject({ result: { content: 'b' } })
    const refusal = { error: { message: 'chat_scratch_not_openable' } }
    expect(await files('files.open', root, 'chart.html')).toMatchObject(refusal)
    expect(await files('files.read', `path:${foreign}`, 'x.html')).toMatchObject({ ok: false })
    expect(await files('files.read', root, 'out/x.html')).toMatchObject({ ok: false })
  })

  it('copies only referenced fork visuals safely and scopes lineage fallback to owner callers', async () => {
    const PNG = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32, 9)
    ])
    const forkRecord = (sessionId: string, parent: string) => ({
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
      forkedFrom: { sessionId: parent, itemId: 'item-1', childBoundary: { kind: 'start' as const } }
    })
    records.set('fork-child', forkRecord('fork-child', SESSION))
    records.set('fork-cycle', forkRecord('fork-cycle', 'fork-cycle'))

    const parentDir = nativeChatScratchFolderFor(stateDirectory, SESSION)
    const childDir = nativeChatScratchFolderFor(stateDirectory, 'fork-child')
    const outside = join(stateDirectory, 'outside.png')
    const html = '<img src="shots/render.png"><img src="linked.png">'
    await mkdir(join(parentDir, 'shots'), { recursive: true })
    await Promise.all([
      writeFile(join(parentDir, 'preview.html'), html),
      writeFile(join(parentDir, 'shots', 'render.png'), PNG),
      writeFile(join(parentDir, '.secret.html'), 'hidden'),
      writeFile(outside, PNG)
    ])
    await symlink(outside, join(parentDir, 'linked.png')).catch(() => {})

    const paired: CallClient = {
      ...STRUCTURED_CLIENT,
      callerScope: { kind: 'runtime-paired', grants: [] }
    }
    const share: CallClient = {
      ...STRUCTURED_CLIENT,
      callerScope: { kind: 'bot-share', botId: 'b1', accountId: 'a1', workspaceTier: true }
    }
    const rpc = async (method: string, params: Record<string, unknown>, client = paired) => {
      const reply = await call(method, params, client)
      return reply.ok ? reply.result : reply
    }
    const img = (params: Record<string, unknown>, client = paired) =>
      rpc('agentSession.readVisualImage', { sessionId: 'fork-child', ...params }, client)
    const doc = (sessionId: string, file: string, client = paired) =>
      rpc('agentSession.readVisual', { sessionId, file }, client)

    const notFound = { ok: false, error: 'not_found' }
    const pngOk = { ok: true, mimeType: 'image/png' }
    expect(await doc('fork-child', 'preview.html')).toMatchObject({ ok: true, html })
    expect(await img({ src: 'shots/render.png' })).toMatchObject(pngOk)
    expect([
      await doc('fork-child', 'preview.html', share),
      await img({ src: 'shots/render.png' }, share),
      await img({ src: 'shots/render.png', sharedCopy: true }),
      await doc('fork-cycle', 'missing.html')
    ]).toEqual([notFound, notFound, notFound, notFound])
    expect(await img({ src: outside, sharedCopy: true })).toEqual({ ok: false, error: 'denied' })

    await mkdir(childDir, { recursive: true })
    await Promise.all([
      writeFile(join(childDir, 'existing.html'), 'keep-me'),
      writeFile(join(parentDir, 'existing.html'), 'do-not-overwrite'),
      writeFile(join(parentDir, 'after-fork.html'), '<img src="linked.png">')
    ])
    await copyNativeChatScratchFolder(
      stateDirectory,
      SESSION,
      'fork-child',
      new Set(['preview.html', 'existing.html', '.secret.html'])
    )
    expect(await img({ src: 'shots/render.png', sharedCopy: true })).toMatchObject(pngOk)
    expect(await readFile(join(childDir, 'preview.html'), 'utf8')).toBe(html)
    expect(await readFile(join(childDir, 'shots', 'render.png'))).toEqual(PNG)
    expect(await readFile(join(childDir, 'existing.html'), 'utf8')).toBe('keep-me')
    for (const absent of ['after-fork.html', '.secret.html', 'linked.png']) {
      await expect(readFile(join(childDir, absent))).rejects.toThrow()
    }
  })
})

async function installActiveMandateBundle(
  db: OrchestrationDb,
  botId: string,
  maxMandateTier: 'M1_READ_AND_REPORT' | 'M2_REVERSIBLE_ROUTINE'
): Promise<void> {
  const store = new BotCapabilityBundleStore(db, { userDataPath: stateDirectory })
  const bundle: BotCapabilityBundle = {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: 'Mandate gateway test worker',
      accepts: ['ops'],
      excludes: [],
      slaTier: 'routine_ops'
    },
    toolkit: {
      cliMode: 'allowlist_hooked',
      authorizedCliCommands: [],
      relayMcpServers: [],
      vaultSkillIds: []
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: [],
      worktreeRepos: [],
      exclusiveResources: [],
      secretGrants: []
    },
    policyAndProbes: {
      maxMandateTier,
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: []
    }
  }
  const proposed = await store.proposeCapabilityBundle({ bundle })
  db.db
    .prepare(
      `UPDATE security_approval_requests
       SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
       WHERE approval_id = ?`
    )
    .run(Date.now(), proposed.approvalId)
  await store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
}

const MANDATE_GATEWAY_WRITE_STUB_METHODS = [
  defineMethod({
    name: 'bots.update',
    ...sharedByBot('workspace'),
    params: z.object({
      botId: z.string().optional(),
      m3GrantToken: z.string().optional()
    }),
    handler: () => ({ updated: true })
  }),
  defineMethod({
    name: 'browser.goto',
    ...notShared('workspace'),
    params: z.object({
      url: z.string(),
      page: z.string().optional(),
      worktree: z.string().optional()
    }),
    handler: () => ({ navigated: true })
  }),
  defineMethod({
    name: 'agentSession.rename',
    ...notShared('workspace'),
    params: z.object({
      sessionId: z.string(),
      name: z.string()
    }),
    handler: () => ({ renamed: true })
  })
]

describe('agentSession.readDeliverableArtifact', () => {
  it('allows desktop, paired human, and mobile UI callers to read deliverables for sessions with an issued caller token or active lease while fencing CLI, agent, plugin, bot-share, compatibility, and M3 callers', async () => {
    const uuidSession = '11111111-2222-4333-8444-555555555555'
    records.set(
      uuidSession,
      agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: uuidSession }))
    )
    const scratchDir = nativeChatScratchFolderFor(stateDirectory, uuidSession)
    await mkdir(join(scratchDir, 'deliverables'), { recursive: true })
    await writeFile(join(scratchDir, 'architecture-overview.html'), '<html>ok</html>', 'utf8')
    await writeFile(
      join(scratchDir, 'deliverables', 'architecture-spec-v1.md'),
      '# Spec v1\n\nBody',
      'utf8'
    )

    const db = new OrchestrationDb(':memory:')
    openOrchestrationDbs.push(db)
    await installActiveMandateBundle(db, 'bot-shared-m1', 'M1_READ_AND_REPORT')
    await installActiveMandateBundle(db, 'bot-m2-gated', 'M2_REVERSIBLE_ROUTINE')
    issueSessionCallerToken({
      orcaSessionId: uuidSession,
      processIncarnation: 'inc-live-bot',
      botId: 'bot-primary'
    })
    acquireFencedResourceLease(db, {
      askId: 'ask-ui-read-1',
      dispatchId: 'dsp-ui-read-1',
      targetBot: 'bot-primary',
      targetChatId: `orca_session_id:${uuidSession}`,
      orcaSessionId: uuidSession,
      boundProcessIncarnation: 'inc-live-bot',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['res:one'],
      slaTier: 'routine_ops'
    })

    const rpcDispatcher = structuredDispatcher(
      {
        getOrchestrationDb: () => db,
        ensureStructuredAgentSessionHost: async () => {}
      },
      [...STRUCTURED_AGENT_SESSION_VISUAL_METHODS, ...MANDATE_GATEWAY_WRITE_STUB_METHODS]
    )

    const desktopArtifact = await rpcDispatcher.dispatch(
      {
        id: 'desktop-artifact',
        authToken: 'desktop-ipc',
        method: 'agentSession.readDeliverableArtifact',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: false
        }
      },
      { ...STRUCTURED_CLIENT, caller: DESKTOP_RPC_CALLER }
    )
    expect(desktopArtifact).toMatchObject({
      ok: true,
      result: {
        ok: true,
        exists: true,
        file: 'deliverables/architecture-spec-v1.md',
        name: 'architecture-spec-v1.md',
        mimeKind: 'markdown',
        previewable: true
      }
    })

    const desktopVisual = await rpcDispatcher.dispatch(
      {
        id: 'desktop-visual',
        authToken: 'desktop-ipc',
        method: 'agentSession.readVisual',
        params: { sessionId: uuidSession, file: 'architecture-overview.html' }
      },
      { ...STRUCTURED_CLIENT, caller: DESKTOP_RPC_CALLER }
    )
    expect(desktopVisual).toMatchObject({
      ok: true,
      result: { ok: true, html: '<html>ok</html>' }
    })

    const pairedHumanOptions = {
      ...STRUCTURED_CLIENT,
      pairedDeviceId: 'paired-desktop-human-1',
      callerScope: { kind: 'runtime-paired' as const, grants: [] }
    }
    const pairedHumanArtifact = await rpcDispatcher.dispatch(
      {
        id: 'paired-human-artifact',
        authToken: 'paired-desktop',
        method: 'agentSession.readDeliverableArtifact',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: false
        }
      },
      pairedHumanOptions
    )
    expect(pairedHumanArtifact).toMatchObject({
      ok: true,
      result: {
        ok: true,
        exists: true,
        file: 'deliverables/architecture-spec-v1.md'
      }
    })

    const pairedHumanVisual = await rpcDispatcher.dispatch(
      {
        id: 'paired-human-visual',
        authToken: 'paired-desktop',
        method: 'agentSession.readVisual',
        params: { sessionId: uuidSession, file: 'architecture-overview.html' }
      },
      pairedHumanOptions
    )
    expect(pairedHumanVisual).toMatchObject({
      ok: true,
      result: { ok: true, html: '<html>ok</html>' }
    })

    const mobileArtifact = await rpcDispatcher.dispatch(
      {
        id: 'mobile-artifact',
        authToken: 'mobile',
        method: 'agentSession.readDeliverableArtifact',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: true
        }
      },
      {
        ...STRUCTURED_MOBILE_CLIENT,
        pairedDeviceId: 'phone-owner-1',
        callerScope: { kind: 'mobile' }
      }
    )
    expect(mobileArtifact).toMatchObject({
      ok: true,
      result: {
        ok: true,
        file: 'deliverables/architecture-spec-v1.md',
        previewText: '# Spec v1\n\nBody'
      }
    })

    // Agent CLI callers omitting sessionCallerToken for the same session still fail closed.
    const cliWithoutToken = await rpcDispatcher.dispatch(
      {
        id: 'cli-no-token',
        authToken: 'cli',
        method: 'agentSession.readDeliverableArtifact',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: false
        }
      },
      { ...STRUCTURED_CLIENT, caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(cliWithoutToken).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    // Paired CLI agent callers (agent: true via capability) omitting token still fail closed.
    const pairedAgentWithoutToken = await rpcDispatcher.dispatch(
      {
        id: 'paired-agent-no-token',
        authToken: 'paired-cli',
        method: 'agentSession.readDeliverableArtifact',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: false
        }
      },
      {
        ...STRUCTURED_CLIENT,
        pairedDeviceId: 'paired-cli-device-1',
        clientCapabilities: [
          ...STRUCTURED_CLIENT.clientCapabilities,
          CLI_AGENT_CALLER_CLIENT_CAPABILITY
        ],
        callerScope: { kind: 'runtime-paired', grants: [] }
      }
    )
    expect(pairedAgentWithoutToken).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    // In-process plugin callers are never exempted as human UI callers.
    const pluginWithoutToken = await rpcDispatcher.dispatch(
      {
        id: 'plugin-no-token',
        authToken: 'plugin',
        method: 'agentSession.readDeliverableArtifact',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: false
        }
      },
      {
        ...STRUCTURED_CLIENT,
        caller: DESKTOP_RPC_CALLER,
        plugin: { key: 'third-party.plugin', name: 'Third Party Plugin' }
      }
    )
    expect(pluginWithoutToken).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    // A forged sessionCallerToken is rejected even on desktop transport.
    const desktopForgedToken = await rpcDispatcher.dispatch(
      {
        id: 'desktop-forged',
        authToken: 'desktop-ipc',
        method: 'agentSession.readDeliverableArtifact',
        sessionCallerToken: 'forged-token',
        params: {
          sessionId: uuidSession,
          file: 'deliverables/architecture-spec-v1.md',
          includePreview: false
        }
      },
      { ...STRUCTURED_CLIENT, caller: DESKTOP_RPC_CALLER }
    )
    expect(desktopForgedToken).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    // bot-share callers (even without CLI agent capability) are never exempted as host human UI.
    const botShareWorkspaceOptions = {
      ...STRUCTURED_CLIENT,
      pairedDeviceId: 'share-device-1',
      callerScope: {
        kind: 'bot-share' as const,
        botId: 'bot-shared-m1',
        accountId: 'acct-teammate',
        workspaceTier: true as const
      }
    }

    const botShareWithSession = await rpcDispatcher.dispatch(
      {
        id: 'bot-share-session',
        authToken: 'share',
        method: 'agentSession.rename',
        params: { sessionId: uuidSession, name: 'tampered' }
      },
      botShareWorkspaceOptions
    )
    expect(botShareWithSession).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const botShareWithBotId = await rpcDispatcher.dispatch(
      {
        id: 'bot-share-bot-id',
        authToken: 'share',
        method: 'bots.update',
        params: { botId: 'bot-shared-m1' }
      },
      botShareWorkspaceOptions
    )
    expect(botShareWithBotId).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
    })

    const botShareWithoutBotOrSession = await rpcDispatcher.dispatch(
      {
        id: 'bot-share-write-no-bot-or-session',
        authToken: 'share',
        method: 'browser.goto',
        params: { url: 'https://example.com', worktree: 'wt-1' }
      },
      botShareWorkspaceOptions
    )
    expect(botShareWithoutBotOrSession).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
    })

    const botShareSpoofedParamBotId = await rpcDispatcher.dispatch(
      {
        id: 'bot-share-spoofed-bot-id',
        authToken: 'share',
        method: 'bots.update',
        params: { botId: 'unbundled-other-bot' }
      },
      botShareWorkspaceOptions
    )
    expect(botShareSpoofedParamBotId).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
    })

    // Non-orchestration methods carrying orchestrationCompatibilityEvidence.agentSessionId are not exempted.
    const compatEvidenceBypassAttempt = await rpcDispatcher.dispatch(
      {
        id: 'desktop-compat-evidence',
        authToken: 'desktop-ipc',
        method: 'bots.update',
        orchestrationCompatibilityEvidence: { agentSessionId: uuidSession },
        params: {}
      },
      { ...STRUCTURED_CLIENT, caller: DESKTOP_RPC_CALLER }
    )
    expect(compatEvidenceBypassAttempt).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    // Non-orchestration methods carrying m3GrantToken are not exempted and must pass M3 verification.
    const m3GrantBypassAttempt = await rpcDispatcher.dispatch(
      {
        id: 'desktop-m3-grant-forged',
        authToken: 'desktop-ipc',
        method: 'bots.update',
        params: { botId: 'bot-m2-gated', m3GrantToken: 'forged-m3-grant-token' }
      },
      { ...STRUCTURED_CLIENT, caller: DESKTOP_RPC_CALLER }
    )
    expect(m3GrantBypassAttempt).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/m3|grant/i) }
    })
  })

  it('resolves deliverables across /clear lineage and bare filenames for owner callers while scoping bot-share callers to the shared session', async () => {
    const rootId = '11111111-2222-4333-8444-555555555555'
    const clearedChildId = '22222222-3333-4444-8555-666666666666'
    records.set(rootId, {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: rootId })),
      conversationCommand: {
        command: 'clear',
        state: 'completed',
        phase: 'committed',
        replacementSessionId: clearedChildId,
        operationId: 'clear-op-1',
        callerKey: 'trusted-local:desktop'
      }
    })
    records.set(
      clearedChildId,
      agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: clearedChildId }))
    )
    clearedFromBySession.set(clearedChildId, [rootId])

    const rootScratch = nativeChatScratchFolderFor(stateDirectory, rootId)
    await mkdir(join(rootScratch, 'deliverables'), { recursive: true })
    await writeFile(
      join(rootScratch, 'deliverables', 'bubbled-spec.md'),
      '# Bubbled Spec\n\nRestored after clear.',
      'utf8'
    )

    const ownerClient: CallClient = {
      ...STRUCTURED_CLIENT,
      callerScope: { kind: 'owner' }
    }
    const shareClient: CallClient = {
      ...STRUCTURED_CLIENT,
      callerScope: { kind: 'bot-share', botId: 'b1', accountId: 'a1', workspaceTier: true }
    }

    expect(
      await call(
        'agentSession.readDeliverableArtifact',
        { sessionId: clearedChildId, file: 'deliverables/bubbled-spec.md', includePreview: true },
        ownerClient
      )
    ).toMatchObject({
      ok: true,
      result: {
        ok: true,
        file: 'deliverables/bubbled-spec.md',
        previewText: '# Bubbled Spec\n\nRestored after clear.'
      }
    })

    // Bare filename also falls back to deliverables/<name> across /clear lineage for owner callers.
    expect(
      await call(
        'agentSession.readDeliverableArtifact',
        { sessionId: clearedChildId, file: 'bubbled-spec.md', includePreview: false },
        ownerClient
      )
    ).toMatchObject({
      ok: true,
      result: {
        ok: true,
        file: 'bubbled-spec.md',
        name: 'bubbled-spec.md'
      }
    })

    // Teammate share callers do not walk /clear ancestors.
    expect(
      await call(
        'agentSession.readDeliverableArtifact',
        { sessionId: clearedChildId, file: 'deliverables/bubbled-spec.md', includePreview: false },
        shareClient
      )
    ).toMatchObject({
      ok: true,
      result: { ok: false, error: 'not_found' }
    })
  })
})
