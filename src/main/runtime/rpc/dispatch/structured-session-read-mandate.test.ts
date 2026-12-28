import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { BotCapabilityBundle } from '../../../../shared/bot-capabilities/bot-capabilities-types'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../../../shared/bots/bot-acts-for'
import { SHARE_BY_SESSION } from '../../../../shared/bots/bot-share-rpc-methods'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import { HistoryParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { SubscribeParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-subscribe-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { acquireFencedResourceLease } from '../../../bots/execution-surface-provisioner'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { BotShareCallerScope } from '../callers/rpc-caller-scope'
import {
  defineMethod,
  defineStreamingMethod,
  notShared,
  sharedByBot,
  type RpcResponse
} from '../core'
import { RpcDispatcher } from '../dispatcher'
import {
  clearSessionCallerTokenRegistry,
  getLatestCallerTokenForSessionLaunch,
  issueSessionCallerToken,
  resolveSessionCallerToken,
  revokeSessionCallerToken
} from './caller-session-token-registry'

const SHARED_BOT_ID = 'bot-shared-chat'
const SHARED_WORKSPACE_ID = 'home-shared-chat'
const OTHER_BOT_ID = 'bot-other-chat'
const OTHER_WORKSPACE_ID = 'home-other-chat'
const TEAMMATE_ACCOUNT_ID = 'acct-teammate-1'
const SHARED_SESSION_ID = '11111111-2222-4333-8444-555555555555'
const OWNER_PRIVATE_SESSION_ID = '22222222-3333-4444-8555-666666666666'
const OTHER_BOT_SESSION_ID = '44444444-5555-4666-8777-888888888888'

const TEAMMATE_ASKER: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: TEAMMATE_ACCOUNT_ID,
  workspaceId: null,
  role: 'member'
}

const BOT_SHARE_ACCOUNT_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: SHARED_BOT_ID,
  accountId: TEAMMATE_ACCOUNT_ID
}

const BOT_SHARE_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: SHARED_BOT_ID,
  accountId: TEAMMATE_ACCOUNT_ID,
  workspaceTier: true
}

const CLIENT_CAPABILITIES = [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]

async function installActiveMandateBundle(
  db: OrchestrationDb,
  userDataPath: string,
  botId: string,
  maxMandateTier: BotCapabilityBundle['policyAndProbes']['maxMandateTier']
): Promise<void> {
  const store = new BotCapabilityBundleStore(db, { userDataPath })
  const bundle: BotCapabilityBundle = {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: 'Shared read mandate test bot',
      accepts: ['chat'],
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
    .run(1_700_000_000_000, proposed.approvalId)
  await store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
}

let tempDir: string
let db: OrchestrationDb
let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'orca-session-read-mandate-'))
  db = new OrchestrationDb(join(tempDir, 'orchestration.db'))
  runtime = new OrcaRuntimeService()
  Object.assign(runtime, { getOrchestrationDb: () => db, getExistingOrchestrationDb: () => db })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockRejectedValue(new Error('installed'))
  vi.spyOn(runtime, 'restoreStructuredAgentSessionTabs').mockResolvedValue(undefined)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([
    makeTestBot({
      id: SHARED_BOT_ID,
      folderWorkspaceId: SHARED_WORKSPACE_ID,
      chatSessionId: OWNER_PRIVATE_SESSION_ID,
      shares: [
        {
          kind: 'account',
          shareId: 'share-teammate-1',
          accountId: TEAMMATE_ACCOUNT_ID,
          name: 'Teammate',
          email: 'teammate@example.com',
          addedAt: 1,
          acceptedAt: 2
        }
      ]
    }),
    makeTestBot({
      id: OTHER_BOT_ID,
      folderWorkspaceId: OTHER_WORKSPACE_ID,
      chatSessionId: OTHER_BOT_SESSION_ID
    })
  ])

  const sharedWorkspaceKey = folderWorkspaceKey(SHARED_WORKSPACE_ID)
  const otherWorkspaceKey = folderWorkspaceKey(OTHER_WORKSPACE_ID)
  db.recordBotConversationActsFor(SHARED_SESSION_ID, { actsFor: [TEAMMATE_ASKER] })
  db.recordBotConversationActsFor(OWNER_PRIVATE_SESSION_ID, { actsFor: [...OWNER_ACTS_FOR] })
  db.recordBotConversationActsFor(OTHER_BOT_SESSION_ID, { actsFor: [...OWNER_ACTS_FOR] })

  const sessionWorkspaces = new Map<string, string>([
    [SHARED_SESSION_ID, sharedWorkspaceKey],
    [OWNER_PRIVATE_SESSION_ID, sharedWorkspaceKey],
    [OTHER_BOT_SESSION_ID, otherWorkspaceKey]
  ])
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub only supplies store lookup used by admission guards.
    {
      deps: {
        store: {
          listConversations: () => [],
          getConversation: (id: string) =>
            sessionWorkspaces.has(id)
              ? { location: { workspaceId: sessionWorkspaces.get(id) } }
              : null
        }
      }
    } as unknown as StructuredAgentSessionHost
  )

  await installActiveMandateBundle(db, tempDir, SHARED_BOT_ID, 'M1_READ_AND_REPORT')

  for (const sessionId of [SHARED_SESSION_ID, OWNER_PRIVATE_SESSION_ID, OTHER_BOT_SESSION_ID]) {
    issueSessionCallerToken({
      orcaSessionId: sessionId,
      processIncarnation: `inc-${sessionId}`,
      botId: sessionId === OTHER_BOT_SESSION_ID ? OTHER_BOT_ID : SHARED_BOT_ID
    })
  }
  acquireFencedResourceLease(db, {
    askId: 'ask-shared-read-1',
    dispatchId: 'dsp-shared-read-1',
    targetBot: SHARED_BOT_ID,
    targetChatId: `orca_session_id:${SHARED_SESSION_ID}`,
    orcaSessionId: SHARED_SESSION_ID,
    boundProcessIncarnation: `inc-${SHARED_SESSION_ID}`,
    primarySurfaceKind: 'exclusive_resource',
    exclusiveResources: ['res:one'],
    slaTier: 'routine_ops'
  })

  dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      defineMethod({
        name: 'agentSession.history',
        permission: 'workspace',
        share: SHARE_BY_SESSION,
        params: HistoryParams,
        handler: ({ sessionId }) => ({ ok: true, sessionId, page: { items: [] } })
      }),
      defineStreamingMethod({
        name: 'agentSession.subscribe',
        permission: 'workspace',
        share: SHARE_BY_SESSION,
        params: SubscribeParams,
        handler: async ({ sessionId }, _ctx, emit) => {
          emit({ type: 'snapshot', sessionId, items: [] })
        }
      }),
      defineMethod({
        name: 'agentSession.readVisual',
        permission: 'workspace',
        share: SHARE_BY_SESSION,
        params: z.object({
          sessionId: z.string(),
          file: z.string(),
          m3GrantToken: z.string().optional(),
          resourceKey: z.string().optional()
        }),
        handler: ({ sessionId, file }) => ({ ok: true, sessionId, file })
      }),
      defineMethod({
        name: 'agentSession.readDeliverableArtifact',
        permission: 'workspace',
        share: SHARE_BY_SESSION,
        params: z.object({ sessionId: z.string(), file: z.string() }),
        handler: ({ sessionId, file }) => ({ ok: true, sessionId, file })
      }),
      defineMethod({
        name: 'agentSession.rename',
        ...notShared('workspace'),
        params: z.object({ sessionId: z.string(), name: z.string() }),
        handler: () => ({ renamed: true })
      }),
      defineMethod({
        name: 'bots.update',
        ...sharedByBot('workspace'),
        params: z.object({ botId: z.string().optional(), m3GrantToken: z.string().optional() }),
        handler: () => ({ updated: true })
      }),
      defineMethod({
        name: 'browser.goto',
        ...notShared('workspace'),
        params: z.object({ url: z.string(), worktree: z.string().optional() }),
        handler: () => ({ navigated: true })
      })
    ]
  })
})

afterEach(() => {
  clearSessionCallerTokenRegistry()
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  db.close()
  rmSync(tempDir, { recursive: true, force: true })
})

async function dispatchStream(
  request: Parameters<RpcDispatcher['dispatchStreamingObjects']>[0],
  options: Parameters<RpcDispatcher['dispatchStreamingObjects']>[2]
): Promise<RpcResponse[]> {
  const frames: RpcResponse[] = []
  await dispatcher.dispatchStreamingObjects(
    request,
    (frame) => {
      frames.push(frame)
    },
    options
  )
  return frames
}

describe('structured session read mandate guard', () => {
  it('allows host desktop, paired desktop, and mobile human UI callers to load history and subscribe to sessions with an issued caller token and active lease', async () => {
    const hostHumanCallers = [
      {
        label: 'desktop',
        options: {
          clientId: 'desktop-renderer',
          clientKind: 'runtime' as const,
          caller: DESKTOP_RPC_CALLER,
          clientCapabilities: CLIENT_CAPABILITIES
        }
      },
      {
        label: 'paired-desktop',
        options: {
          clientId: 'paired-desktop-1',
          clientKind: 'runtime' as const,
          pairedDeviceId: 'paired-desktop-1',
          callerScope: { kind: 'runtime-paired' as const, grants: [] },
          clientCapabilities: CLIENT_CAPABILITIES
        }
      },
      {
        label: 'mobile',
        options: {
          clientId: 'phone-owner-1',
          clientKind: 'mobile' as const,
          pairedDeviceId: 'phone-owner-1',
          callerScope: { kind: 'mobile' as const },
          clientCapabilities: CLIENT_CAPABILITIES
        }
      }
    ]

    for (const { label, options } of hostHumanCallers) {
      const history = await dispatcher.dispatch(
        {
          id: `${label}-history`,
          authToken: '',
          method: 'agentSession.history',
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options
      )
      expect(history, `${label} history`).toMatchObject({
        ok: true,
        result: { ok: true, sessionId: SHARED_SESSION_ID }
      })

      const streamFrames = await dispatchStream(
        {
          id: `${label}-subscribe`,
          authToken: '',
          method: 'agentSession.subscribe',
          params: { sessionId: SHARED_SESSION_ID }
        },
        options
      )
      expect(streamFrames, `${label} subscribe`).toEqual([
        expect.objectContaining({
          ok: true,
          streaming: true,
          result: { type: 'snapshot', sessionId: SHARED_SESSION_ID, items: [] }
        })
      ])
    }
  })

  it('allows human bot-share UI callers to read shared chat history, stream, visuals, and deliverables while preserving SHARE_BY_SESSION isolation and write fencing', async () => {
    const botShareAccountHumanOptions = {
      clientId: 'teammate-desktop-1',
      clientKind: 'runtime' as const,
      pairedDeviceId: 'teammate-desktop-1',
      callerScope: BOT_SHARE_ACCOUNT_SCOPE,
      clientCapabilities: CLIENT_CAPABILITIES
    }
    const botShareWorkspaceHumanOptions = {
      clientId: 'teammate-desktop-1',
      clientKind: 'runtime' as const,
      pairedDeviceId: 'teammate-desktop-1',
      callerScope: BOT_SHARE_SCOPE,
      clientCapabilities: CLIENT_CAPABILITIES
    }

    for (const [tier, options] of [
      ['account-tier', botShareAccountHumanOptions],
      ['workspace-tier', botShareWorkspaceHumanOptions]
    ] as const) {
      const history = await dispatcher.dispatch(
        {
          id: `share-${tier}-history`,
          authToken: '',
          method: 'agentSession.history',
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options
      )
      expect(history, `${tier} history`).toMatchObject({
        ok: true,
        result: { ok: true, sessionId: SHARED_SESSION_ID }
      })

      const subscribeFrames = await dispatchStream(
        {
          id: `share-${tier}-subscribe`,
          authToken: '',
          method: 'agentSession.subscribe',
          params: { sessionId: SHARED_SESSION_ID }
        },
        options
      )
      expect(subscribeFrames, `${tier} subscribe`).toEqual([
        expect.objectContaining({
          ok: true,
          streaming: true,
          result: { type: 'snapshot', sessionId: SHARED_SESSION_ID, items: [] }
        })
      ])

      const visual = await dispatcher.dispatch(
        {
          id: `share-${tier}-visual`,
          authToken: '',
          method: 'agentSession.readVisual',
          params: { sessionId: SHARED_SESSION_ID, file: 'overview.html' }
        },
        options
      )
      expect(visual, `${tier} visual`).toMatchObject({
        ok: true,
        result: { ok: true, file: 'overview.html' }
      })

      const artifact = await dispatcher.dispatch(
        {
          id: `share-${tier}-artifact`,
          authToken: '',
          method: 'agentSession.readDeliverableArtifact',
          params: { sessionId: SHARED_SESSION_ID, file: 'deliverables/spec.md' }
        },
        options
      )
      expect(artifact, `${tier} artifact`).toMatchObject({
        ok: true,
        result: { ok: true, file: 'deliverables/spec.md' }
      })
    }

    // Account-tier bot-share fails SHARE_BY_SESSION admission with not_found for another bot's session (no token-existence oracle).
    const otherBotHistory = await dispatcher.dispatch(
      {
        id: 'share-account-other-bot-history',
        authToken: '',
        method: 'agentSession.history',
        params: { sessionId: OTHER_BOT_SESSION_ID, direction: 'tail' }
      },
      botShareAccountHumanOptions
    )
    expect(otherBotHistory).toMatchObject({
      ok: false,
      error: { code: 'not_found' }
    })

    const otherBotSubscribe = await dispatchStream(
      {
        id: 'share-account-other-bot-subscribe',
        authToken: '',
        method: 'agentSession.subscribe',
        params: { sessionId: OTHER_BOT_SESSION_ID }
      },
      botShareAccountHumanOptions
    )
    expect(otherBotSubscribe).toEqual([
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'not_found' })
      })
    ])

    // Write/mutation methods from bot-share remain strictly fenced.
    const rename = await dispatcher.dispatch(
      {
        id: 'share-rename',
        authToken: '',
        method: 'agentSession.rename',
        params: { sessionId: SHARED_SESSION_ID, name: 'tampered' }
      },
      botShareWorkspaceHumanOptions
    )
    expect(rename).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const updateBot = await dispatcher.dispatch(
      {
        id: 'share-bots-update',
        authToken: '',
        method: 'bots.update',
        params: { botId: SHARED_BOT_ID }
      },
      botShareWorkspaceHumanOptions
    )
    expect(updateBot).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
    })

    const navigate = await dispatcher.dispatch(
      {
        id: 'share-browser-goto',
        authToken: '',
        method: 'browser.goto',
        params: { url: 'https://example.com', worktree: 'wt-1' }
      },
      botShareWorkspaceHumanOptions
    )
    expect(navigate).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
    })
  })

  it('keeps CLI, paired CLI agent, plugin, forged token, compatibility evidence, and M3 grant callers fenced on history and subscribe', async () => {
    const cliHistory = await dispatcher.dispatch(
      {
        id: 'cli-history',
        authToken: '',
        method: 'agentSession.history',
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        clientId: 'local-cli',
        caller: LOCAL_CLI_RPC_CALLER,
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(cliHistory).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const cliSubscribe = await dispatchStream(
      {
        id: 'cli-subscribe',
        authToken: '',
        method: 'agentSession.subscribe',
        params: { sessionId: SHARED_SESSION_ID }
      },
      {
        clientId: 'local-cli',
        caller: LOCAL_CLI_RPC_CALLER,
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(cliSubscribe).toEqual([
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ message: expect.stringMatching(/caller token/i) })
      })
    ])

    const pairedAgentBotShare = await dispatcher.dispatch(
      {
        id: 'paired-agent-bot-share-history',
        authToken: '',
        method: 'agentSession.history',
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        clientId: 'paired-cli-agent',
        clientKind: 'runtime',
        pairedDeviceId: 'paired-cli-agent',
        callerScope: BOT_SHARE_SCOPE,
        clientCapabilities: [...CLIENT_CAPABILITIES, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      }
    )
    expect(pairedAgentBotShare).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const pluginBotShare = await dispatcher.dispatch(
      {
        id: 'plugin-bot-share-history',
        authToken: '',
        method: 'agentSession.history',
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        clientId: 'teammate-plugin',
        clientKind: 'runtime',
        pairedDeviceId: 'teammate-plugin',
        callerScope: BOT_SHARE_SCOPE,
        plugin: { key: 'third-party.plugin', name: 'Third Party Plugin' },
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(pluginBotShare).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const forgedTokenBotShare = await dispatcher.dispatch(
      {
        id: 'forged-token-bot-share-history',
        authToken: '',
        method: 'agentSession.history',
        sessionCallerToken: 'forged-caller-token',
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        clientId: 'teammate-desktop-1',
        clientKind: 'runtime',
        pairedDeviceId: 'teammate-desktop-1',
        callerScope: BOT_SHARE_SCOPE,
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(forgedTokenBotShare).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const compatEvidenceBotShare = await dispatcher.dispatch(
      {
        id: 'compat-evidence-bot-share-history',
        authToken: '',
        method: 'agentSession.history',
        orchestrationCompatibilityEvidence: { agentSessionId: SHARED_SESSION_ID },
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        clientId: 'teammate-desktop-1',
        clientKind: 'runtime',
        pairedDeviceId: 'teammate-desktop-1',
        callerScope: BOT_SHARE_SCOPE,
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(compatEvidenceBotShare).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token/i) }
    })

    const m3GrantBotShare = await dispatcher.dispatch(
      {
        id: 'm3-grant-bot-share-visual',
        authToken: '',
        method: 'agentSession.readVisual',
        params: {
          sessionId: SHARED_SESSION_ID,
          file: 'overview.html',
          m3GrantToken: 'forged-m3-grant'
        }
      },
      {
        clientId: 'teammate-desktop-1',
        clientKind: 'runtime',
        pairedDeviceId: 'teammate-desktop-1',
        callerScope: BOT_SHARE_SCOPE,
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(m3GrantBotShare).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token|m3|grant/i) }
    })

    const resourceKeyBotShare = await dispatcher.dispatch(
      {
        id: 'resource-key-bot-share-visual',
        authToken: '',
        method: 'agentSession.readVisual',
        params: {
          sessionId: SHARED_SESSION_ID,
          file: 'overview.html',
          resourceKey: 'res:other'
        }
      },
      {
        clientId: 'teammate-desktop-1',
        clientKind: 'runtime',
        pairedDeviceId: 'teammate-desktop-1',
        callerScope: BOT_SHARE_SCOPE,
        clientCapabilities: CLIENT_CAPABILITIES
      }
    )
    expect(resourceKeyBotShare).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/caller token|resource/i) }
    })
  })
})

describe('caller session token registry launch-token hygiene', () => {
  it('clears latest launch token on single-token revocation and preserves newer tokens when revoking older ones', () => {
    clearSessionCallerTokenRegistry()
    const first = issueSessionCallerToken({
      orcaSessionId: SHARED_SESSION_ID,
      processIncarnation: 'inc-1',
      botId: SHARED_BOT_ID
    })
    const second = issueSessionCallerToken({
      orcaSessionId: SHARED_SESSION_ID,
      processIncarnation: 'inc-2',
      botId: SHARED_BOT_ID
    })

    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBe(second.token)
    expect(revokeSessionCallerToken(first.token)).toBe(true)
    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBe(second.token)

    expect(revokeSessionCallerToken(second.token)).toBe(true)
    expect(resolveSessionCallerToken(second.token)).toBeNull()
    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBeNull()
  })

  it('evicts stale latest launch tokens when the bounded token store overflows', () => {
    clearSessionCallerTokenRegistry()
    const firstSession = '33333333-4444-4555-8666-777777777777'
    const oldest = issueSessionCallerToken({
      orcaSessionId: firstSession,
      processIncarnation: 'inc-oldest',
      botId: SHARED_BOT_ID
    })
    for (let index = 0; index < 4_096; index += 1) {
      issueSessionCallerToken({
        orcaSessionId: `session-fill-${index}`,
        processIncarnation: `inc-${index}`,
        botId: SHARED_BOT_ID
      })
    }
    expect(resolveSessionCallerToken(oldest.token)).toBeNull()
    expect(getLatestCallerTokenForSessionLaunch(firstSession)).toBeNull()
  })
})
