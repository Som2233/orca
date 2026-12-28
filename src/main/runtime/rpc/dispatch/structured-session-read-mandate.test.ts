import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SHARE_BY_ENVELOPE_SESSION } from '../../../../shared/bots/bot-share-rpc-methods'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import { RUNTIME_BINARY_CHANNELS_CAPABILITY } from '../../../../shared/remote-runtime/protocol/runtime-binary-channel'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { resolveBinaryChannelCapabilities } from '../callers/runtime-client-capabilities'
import type { RpcAnyMethodDeclaration, RpcMethod, RpcStreamingMethod } from '../core'
import { loadAllRpcMethods } from '../methods/rpc-method-registry'
import {
  clearSessionCallerTokenRegistry,
  getLatestCallerTokenBindingForSession,
  getLatestCallerTokenForSessionLaunch,
  hasIssuedCallerTokenForSession,
  issueSessionCallerToken,
  resolveSessionCallerToken,
  revokeCallerTokensForSession,
  revokeSessionCallerToken
} from './caller-session-token-registry'
import {
  BOT_SHARE_HUMAN_UI_CHAT_READ_METHODS,
  isBotShareHumanUiChatReadMethod,
  isWriteRpcMethod
} from './mandate-rpc-policy'
import { enforceRpcDispatcherMandateGateway } from './rpc-dispatcher-mandate-guard'
import {
  BOT_SHARE_ACCOUNT_SCOPE,
  BOT_SHARE_SCOPE,
  CLIENT_CAPABILITIES,
  createMandateTestHarness,
  OTHER_BOT_ID,
  OTHER_BOT_LEASED_WORKER_SESSION_ID,
  OTHER_BOT_SESSION_ID,
  OTHER_BOT_UNTOKENED_SESSION_ID,
  OWNER_OTHER_WORKSPACE_SESSION_ID,
  SHARED_BOT_ID,
  SHARED_SESSION_ID,
  SHARED_UNTOKENED_SESSION_ID,
  SHARED_WORKER_SESSION_ID,
  type MandateTestHarness
} from './structured-session-read-mandate.test-support'

const ALL_RPC_METHODS = await loadAllRpcMethods()
const REGISTERED_METHODS_BY_NAME: ReadonlyMap<string, RpcAnyMethodDeclaration> = new Map<
  string,
  RpcAnyMethodDeclaration
>(ALL_RPC_METHODS.map((method) => [method.name, method]))

const UNARY_STUB_NAMES = [
  'agentSession.history',
  'agentSession.readVisual',
  'agentSession.readVisualImage',
  'agentSession.readDeliverableArtifact',
  'agentSessionAttachment.read',
  'agentSessionAttachment.readTextChunk',
  'agentSessionAttachment.uploadStart',
  'agentSession.send',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.cancel',
  'agentSession.rewind',
  'agentSession.rename',
  'agentSession.close',
  'bots.update',
  'browser.goto'
] as const

let h: MandateTestHarness

function makeEnvelope(sessionId: string) {
  return {
    sessionId,
    clientOperationId: 'op-1',
    expectedRuntimeFence: 1,
    payloadFingerprint: 'a'.repeat(64)
  }
}

function buildAgentSessionMutations(sessionId: string) {
  return [
    {
      method: 'agentSession.send',
      params: {
        envelope: makeEnvelope(sessionId),
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      }
    },
    {
      method: 'agentSession.respondToApproval',
      params: {
        envelope: makeEnvelope(sessionId),
        itemId: 'item-1',
        expectedRevision: 1,
        optionId: 'allow'
      }
    },
    {
      method: 'agentSession.respondToQuestion',
      params: {
        envelope: makeEnvelope(sessionId),
        itemId: 'item-2',
        expectedRevision: 1,
        optionId: 'yes'
      }
    },
    {
      method: 'agentSession.setOption',
      params: { envelope: makeEnvelope(sessionId), key: 'model', value: 'opus' }
    },
    {
      method: 'agentSession.setTargetSelection',
      params: { envelope: makeEnvelope(sessionId), targetSelection: null }
    },
    { method: 'agentSession.cancel', params: { envelope: makeEnvelope(sessionId) } },
    {
      method: 'agentSession.rewind',
      params: { envelope: makeEnvelope(sessionId), itemId: 'item-3', expectedEpoch: 'epoch-1' }
    },
    { method: 'agentSession.rename', params: { sessionId, name: 'tampered' } },
    { method: 'agentSession.close', params: { sessionId } },
    {
      method: 'agentSessionAttachment.uploadStart',
      params: { sessionId, name: 'note.txt', byteLength: 4 }
    }
  ] as const
}

function buildRegisteredStubMethods(): (RpcMethod | RpcStreamingMethod)[] {
  const methods: (RpcMethod | RpcStreamingMethod)[] = UNARY_STUB_NAMES.map((name) => {
    const m = REGISTERED_METHODS_BY_NAME.get(name)
    if (!m || ('stream' in m && m.stream)) {
      throw new Error(`Expected unary RPC method: ${name}`)
    }
    return {
      name: m.name,
      permission: m.permission,
      share: m.share,
      params: m.params,
      handler: (params) => ({ ok: true, params })
    }
  })
  const sub = REGISTERED_METHODS_BY_NAME.get('agentSession.subscribe')
  if (!sub || !('stream' in sub) || !sub.stream) {
    throw new Error('Expected streaming RPC method: agentSession.subscribe')
  }
  methods.push({
    name: sub.name,
    permission: sub.permission,
    share: sub.share,
    params: sub.params,
    stream: true,
    handler: async (params, _ctx, emit) => void emit({ type: 'snapshot', params })
  })
  return methods
}

beforeEach(async () => {
  h = await createMandateTestHarness(buildRegisteredStubMethods())
})

afterEach(() => {
  h.dispose()
})

describe('registered RPC contract invariants for mandate policy', () => {
  it('registers all 17 bot-share human UI chat read methods as shared and strictly read-only', () => {
    expect(BOT_SHARE_HUMAN_UI_CHAT_READ_METHODS.size).toBe(17)
    for (const methodName of BOT_SHARE_HUMAN_UI_CHAT_READ_METHODS) {
      const registered = REGISTERED_METHODS_BY_NAME.get(methodName)
      expect(registered, `${methodName} must be registered`).toBeDefined()
      expect(registered?.share, `${methodName} share must not be not-shared`).not.toBe('not-shared')
      expect(isBotShareHumanUiChatReadMethod(methodName), `${methodName} allowlist`).toBe(true)
      expect(isWriteRpcMethod(methodName, {}), `${methodName} must be read-only`).toBe(false)
    }
  })

  it('classifies every registered SHARE_BY_ENVELOPE_SESSION and state-mutating agentSession method as write', () => {
    const envelopeSessionMethods = ALL_RPC_METHODS.filter(
      (method) => method.share === SHARE_BY_ENVELOPE_SESSION
    )
    expect(envelopeSessionMethods.length).toBeGreaterThan(0)
    for (const method of envelopeSessionMethods) {
      expect(isWriteRpcMethod(method.name, {}), `${method.name} must be write`).toBe(true)
      expect(
        isBotShareHumanUiChatReadMethod(method.name),
        `${method.name} must not be read-exempt`
      ).toBe(false)
    }

    for (const extraWriteMethod of [
      'agentSession.rewind',
      'agentSession.rename',
      'agentSession.close',
      'agentSession.delete',
      'agentSession.create',
      'agentSession.ensure',
      'agentSession.conversationCommand',
      'agentSession.threadGoal',
      'agentSession.sleepWorkspace',
      'agentSession.queuedMessageEditHold',
      'agentSessionAttachment.uploadStart',
      'agentSessionAttachment.uploadAppend',
      'agentSessionAttachment.uploadCommit',
      'agentSessionAttachment.uploadAbort',
      'agentSessionAttachment.uploadStream'
    ]) {
      expect(
        REGISTERED_METHODS_BY_NAME.has(extraWriteMethod),
        `${extraWriteMethod} must exist in registry`
      ).toBe(true)
      expect(isWriteRpcMethod(extraWriteMethod, {}), `${extraWriteMethod} must be write`).toBe(true)
      expect(
        isBotShareHumanUiChatReadMethod(extraWriteMethod),
        `${extraWriteMethod} must not be read-exempt`
      ).toBe(false)
    }
  })
})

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
      const history = await h.dispatcher.dispatch(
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
        result: { ok: true, params: { sessionId: SHARED_SESSION_ID, direction: 'tail' } }
      })

      const streamFrames = await h.dispatchStream(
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
          result: { type: 'snapshot', params: { sessionId: SHARED_SESSION_ID } }
        })
      ])
    }
  })

  it('allows human bot-share UI callers to read shared chats, worker chats, visuals, deliverables, and attachments while blocking cross-bot, cross-workspace, scratchFolder, and write calls', async () => {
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

    const allowedReadCalls = [
      {
        method: 'agentSession.history',
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        method: 'agentSession.readVisual',
        params: { sessionId: SHARED_SESSION_ID, file: 'overview.html' }
      },
      {
        method: 'agentSession.readVisualImage',
        params: { sessionId: SHARED_SESSION_ID, src: 'shots/preview.png' }
      },
      {
        method: 'agentSession.readDeliverableArtifact',
        params: { sessionId: SHARED_SESSION_ID, file: 'deliverables/spec.md' }
      },
      { method: 'agentSessionAttachment.read', params: { path: h.attachmentPaths.shared } }
    ] as const

    for (const [tier, options] of [
      ['account-tier', botShareAccountHumanOptions],
      ['workspace-tier', botShareWorkspaceHumanOptions]
    ] as const) {
      for (const { method, params } of allowedReadCalls) {
        const response = await h.dispatcher.dispatch(
          { id: `share-${tier}-${method}`, authToken: '', method, params },
          options
        )
        expect(response, `${tier} ${method}`).toMatchObject({ ok: true })
      }
      const subscribeFrames = await h.dispatchStream(
        {
          id: `share-${tier}-subscribe`,
          authToken: '',
          method: 'agentSession.subscribe',
          params: { sessionId: SHARED_SESSION_ID }
        },
        options
      )
      expect(subscribeFrames, `${tier} subscribe`).toEqual([
        expect.objectContaining({ ok: true, streaming: true })
      ])
    }

    // Legitimate workspace-tier teammate access to the shared bot's worker workspace succeeds.
    expect(
      await h.dispatcher.dispatch(
        {
          id: 'share-workspace-worker-history',
          authToken: '',
          method: 'agentSession.history',
          params: { sessionId: SHARED_WORKER_SESSION_ID, direction: 'tail' }
        },
        botShareWorkspaceHumanOptions
      )
    ).toMatchObject({ ok: true })
    expect(
      await h.dispatcher.dispatch(
        {
          id: 'share-workspace-worker-attachment',
          authToken: '',
          method: 'agentSessionAttachment.read',
          params: { path: h.attachmentPaths.sharedWorker }
        },
        botShareWorkspaceHumanOptions
      )
    ).toMatchObject({ ok: true })

    // B-01: cross-bot tokened/leased sessions are fenced at gateway; untokened cross-bot, cross-workspace, scratchFolder, and cross-bot attachments fail with session_not_found.
    const notFoundBlocks = [
      {
        label: 'other-bot-untokened',
        method: 'agentSession.history',
        params: { sessionId: OTHER_BOT_UNTOKENED_SESSION_ID, direction: 'tail' }
      },
      {
        label: 'owner-private-workspace',
        method: 'agentSession.history',
        params: { sessionId: OWNER_OTHER_WORKSPACE_SESSION_ID, direction: 'tail' }
      },
      {
        label: 'readVisualImage-scratchFolder',
        method: 'agentSession.readVisualImage',
        params: {
          scratchFolder: `path:${join(h.tempDir, 'any-session-scratch')}`,
          src: 'shots/secret.png'
        }
      },
      {
        label: 'other-bot-attachment',
        method: 'agentSessionAttachment.read',
        params: { path: h.attachmentPaths.otherBot }
      },
      {
        label: 'owner-private-attachment',
        method: 'agentSessionAttachment.read',
        params: { path: h.attachmentPaths.ownerPrivateWorkspace }
      }
    ] as const

    for (const [tier, options] of [
      ['account-tier', botShareAccountHumanOptions],
      ['workspace-tier', botShareWorkspaceHumanOptions]
    ] as const) {
      for (const sessionId of [OTHER_BOT_SESSION_ID, OTHER_BOT_LEASED_WORKER_SESSION_ID]) {
        expect(
          await h.dispatcher.dispatch(
            {
              id: `share-${tier}-cross-bot-${sessionId}`,
              authToken: '',
              method: 'agentSession.history',
              params: { sessionId, direction: 'tail' }
            },
            options
          ),
          `${tier} cross-bot gateway ${sessionId}`
        ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/caller token/i) } })
      }
      expect(
        await h.dispatchStream(
          {
            id: `share-${tier}-other-bot-subscribe`,
            authToken: '',
            method: 'agentSession.subscribe',
            params: { sessionId: OTHER_BOT_SESSION_ID }
          },
          options
        ),
        `${tier} other-bot subscribe`
      ).toEqual([
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ message: expect.stringMatching(/caller token/i) })
        })
      ])
      for (const { label, method, params } of notFoundBlocks) {
        expect(
          await h.dispatcher.dispatch(
            { id: `share-${tier}-${label}`, authToken: '', method, params },
            options
          ),
          `${tier} ${label}`
        ).toMatchObject({ ok: false, error: { code: 'not_found', message: 'session_not_found' } })
      }
    }

    // Gateway defense-in-depth rejects bot-share exemption when paramBotId !== scopeBotId.
    expect(() =>
      enforceRpcDispatcherMandateGateway(
        h.runtime,
        'agentSession.history',
        { sessionId: SHARED_SESSION_ID, botId: OTHER_BOT_ID },
        {
          callerScope: BOT_SHARE_SCOPE,
          transportCaller: { kind: 'paired-device', deviceId: 'teammate-desktop-1' }
        }
      )
    ).toThrow(/caller token/i)

    // Write/mutation methods from bot-share remain strictly fenced.
    expect(
      await h.dispatcher.dispatch(
        {
          id: 'share-rename',
          authToken: '',
          method: 'agentSession.rename',
          params: { sessionId: SHARED_SESSION_ID, name: 'tampered' }
        },
        botShareWorkspaceHumanOptions
      )
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/caller token/i) } })

    expect(
      await h.dispatcher.dispatch(
        {
          id: 'share-bots-update',
          authToken: '',
          method: 'bots.update',
          params: { botId: SHARED_BOT_ID, updates: { name: 'Tampered' } }
        },
        botShareWorkspaceHumanOptions
      )
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) } })

    expect(
      await h.dispatcher.dispatch(
        {
          id: 'share-browser-goto',
          authToken: '',
          method: 'browser.goto',
          params: { url: 'https://example.com', worktree: 'wt-1' }
        },
        botShareWorkspaceHumanOptions
      )
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) } })
  })

  it('fences SHARE_BY_ENVELOPE_SESSION and state-mutating agentSession methods for CLI agents without tokens and for bot-share callers under M1 read-only mandate', async () => {
    const localCliOptions = {
      clientId: 'local-cli',
      caller: LOCAL_CLI_RPC_CALLER,
      clientCapabilities: CLIENT_CAPABILITIES
    }
    const pairedCliAgentOptions = {
      clientId: 'paired-cli-agent',
      clientKind: 'runtime' as const,
      pairedDeviceId: 'paired-cli-agent',
      callerScope: { kind: 'runtime-paired' as const, grants: [] },
      clientCapabilities: [...CLIENT_CAPABILITIES, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    }
    const botShareWorkspaceOptions = {
      clientId: 'teammate-desktop-1',
      clientKind: 'runtime' as const,
      pairedDeviceId: 'teammate-desktop-1',
      callerScope: BOT_SHARE_SCOPE,
      clientCapabilities: CLIENT_CAPABILITIES
    }

    for (const { method, params } of buildAgentSessionMutations(SHARED_SESSION_ID)) {
      expect(
        await h.dispatcher.dispatch(
          { id: `local-cli-${method}`, authToken: '', method, params },
          localCliOptions
        ),
        `local CLI ${method}`
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/caller token/i) } })

      expect(
        await h.dispatcher.dispatch(
          { id: `paired-cli-${method}`, authToken: '', method, params },
          pairedCliAgentOptions
        ),
        `paired CLI ${method}`
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/caller token/i) } })
    }

    for (const { method, params } of buildAgentSessionMutations(SHARED_UNTOKENED_SESSION_ID)) {
      expect(
        await h.dispatcher.dispatch(
          { id: `bot-share-m1-${method}`, authToken: '', method, params },
          botShareWorkspaceOptions
        ),
        `bot-share M1 ${method}`
      ).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
      })
    }
  })

  it('keeps CLI, paired CLI agent, binary-channel-resolved CLI agent, plugin, forged token, compatibility evidence, M3 grant, and resourceKey callers fenced', async () => {
    const binaryChannelCaps = resolveBinaryChannelCapabilities(CLIENT_CAPABILITIES, [
      ...CLIENT_CAPABILITIES,
      RUNTIME_BINARY_CHANNELS_CAPABILITY,
      CLI_AGENT_CALLER_CLIENT_CAPABILITY
    ])

    const fencedHistoryCalls = [
      {
        label: 'local-cli',
        request: {
          id: 'cli-history',
          authToken: '',
          method: 'agentSession.history',
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options: {
          clientId: 'local-cli',
          caller: LOCAL_CLI_RPC_CALLER,
          clientCapabilities: CLIENT_CAPABILITIES
        }
      },
      {
        label: 'paired-cli-binary-channel',
        request: {
          id: 'paired-agent-binary-channel-history',
          authToken: '',
          method: 'agentSession.history',
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options: {
          clientId: 'paired-cli-agent',
          clientKind: 'runtime' as const,
          pairedDeviceId: 'paired-cli-agent',
          callerScope: BOT_SHARE_SCOPE,
          clientCapabilities: binaryChannelCaps
        }
      },
      {
        label: 'plugin-bot-share',
        request: {
          id: 'plugin-bot-share-history',
          authToken: '',
          method: 'agentSession.history',
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options: {
          clientId: 'teammate-plugin',
          clientKind: 'runtime' as const,
          pairedDeviceId: 'teammate-plugin',
          callerScope: BOT_SHARE_SCOPE,
          plugin: { key: 'third-party.plugin', name: 'Third Party Plugin' },
          clientCapabilities: CLIENT_CAPABILITIES
        }
      },
      {
        label: 'forged-token-bot-share',
        request: {
          id: 'forged-token-bot-share-history',
          authToken: '',
          method: 'agentSession.history',
          sessionCallerToken: 'forged-caller-token',
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options: {
          clientId: 'teammate-desktop-1',
          clientKind: 'runtime' as const,
          pairedDeviceId: 'teammate-desktop-1',
          callerScope: BOT_SHARE_SCOPE,
          clientCapabilities: CLIENT_CAPABILITIES
        }
      },
      {
        label: 'compat-evidence-bot-share',
        request: {
          id: 'compat-evidence-bot-share-history',
          authToken: '',
          method: 'agentSession.history',
          orchestrationCompatibilityEvidence: { agentSessionId: SHARED_SESSION_ID },
          params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
        },
        options: {
          clientId: 'teammate-desktop-1',
          clientKind: 'runtime' as const,
          pairedDeviceId: 'teammate-desktop-1',
          callerScope: BOT_SHARE_SCOPE,
          clientCapabilities: CLIENT_CAPABILITIES
        }
      }
    ] as const

    for (const { label, request, options } of fencedHistoryCalls) {
      expect(await h.dispatcher.dispatch(request, options), label).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/caller token/i) }
      })
    }

    expect(
      await h.dispatchStream(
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
    ).toEqual([
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ message: expect.stringMatching(/caller token/i) })
      })
    ])

    expect(() =>
      enforceRpcDispatcherMandateGateway(
        h.runtime,
        'agentSession.readVisual',
        { sessionId: SHARED_SESSION_ID, file: 'overview.html', m3GrantToken: 'forged-m3-grant' },
        {
          callerScope: BOT_SHARE_SCOPE,
          transportCaller: { kind: 'paired-device', deviceId: 'teammate-desktop-1' }
        }
      )
    ).toThrow(/caller token|m3|grant/i)

    expect(() =>
      enforceRpcDispatcherMandateGateway(
        h.runtime,
        'agentSession.readVisual',
        { sessionId: SHARED_SESSION_ID, file: 'overview.html', resourceKey: 'res:other' },
        {
          callerScope: BOT_SHARE_SCOPE,
          transportCaller: { kind: 'paired-device', deviceId: 'teammate-desktop-1' }
        }
      )
    ).toThrow(/caller token|resource/i)
  })
})

describe('caller session token registry launch-token hygiene', () => {
  it('falls back to T1 when T2 is revoked and clears cleanly once all tokens for the session are revoked', () => {
    clearSessionCallerTokenRegistry()
    const first = issueSessionCallerToken({
      orcaSessionId: SHARED_SESSION_ID,
      processIncarnation: 'inc-1',
      botId: SHARED_BOT_ID,
      now: 1_000
    })
    const second = issueSessionCallerToken({
      orcaSessionId: SHARED_SESSION_ID,
      processIncarnation: 'inc-2',
      botId: SHARED_BOT_ID,
      now: 2_000
    })

    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBe(second.token)
    expect(revokeSessionCallerToken(second.token)).toBe(true)
    expect(resolveSessionCallerToken(second.token)).toBeNull()
    expect(hasIssuedCallerTokenForSession(SHARED_SESSION_ID)).toBe(true)
    expect(getLatestCallerTokenBindingForSession(SHARED_SESSION_ID)).toEqual(first.binding)
    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBe(first.token)

    expect(revokeSessionCallerToken(first.token)).toBe(true)
    expect(resolveSessionCallerToken(first.token)).toBeNull()
    expect(hasIssuedCallerTokenForSession(SHARED_SESSION_ID)).toBe(false)
    expect(getLatestCallerTokenBindingForSession(SHARED_SESSION_ID)).toBeNull()
    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBeNull()
  })

  it('preserves newer tokens when revoking older ones and trims orcaSessionId consistently across issue, lookup, and revoke', () => {
    clearSessionCallerTokenRegistry()
    expect(() =>
      issueSessionCallerToken({
        orcaSessionId: '   ',
        processIncarnation: 'inc-blank',
        botId: SHARED_BOT_ID
      })
    ).toThrow(/non-empty/i)

    const paddedSessionId = `  ${SHARED_SESSION_ID}  `
    const first = issueSessionCallerToken({
      orcaSessionId: paddedSessionId,
      processIncarnation: 'inc-1',
      botId: SHARED_BOT_ID,
      now: 1_000
    })
    expect(first.binding.orcaSessionId).toBe(SHARED_SESSION_ID)

    const second = issueSessionCallerToken({
      orcaSessionId: SHARED_SESSION_ID,
      processIncarnation: 'inc-2',
      botId: SHARED_BOT_ID,
      now: 2_000
    })

    expect(getLatestCallerTokenForSessionLaunch(paddedSessionId)).toBe(second.token)
    expect(revokeSessionCallerToken(first.token)).toBe(true)
    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBe(second.token)

    expect(revokeCallerTokensForSession(paddedSessionId)).toBe(1)
    expect(hasIssuedCallerTokenForSession(SHARED_SESSION_ID)).toBe(false)
    expect(getLatestCallerTokenForSessionLaunch(SHARED_SESSION_ID)).toBeNull()
  })

  it('evicts stale latest launch tokens when the bounded token store overflows while preserving surviving newer tokens', () => {
    clearSessionCallerTokenRegistry()
    const firstSession = '33333333-4444-4555-8666-777777777777'
    const oldest = issueSessionCallerToken({
      orcaSessionId: firstSession,
      processIncarnation: 'inc-oldest',
      botId: SHARED_BOT_ID
    })
    for (let index = 0; index < 4_095; index += 1) {
      issueSessionCallerToken({
        orcaSessionId: `session-fill-${index}`,
        processIncarnation: `inc-${index}`,
        botId: SHARED_BOT_ID
      })
    }
    const newest = issueSessionCallerToken({
      orcaSessionId: firstSession,
      processIncarnation: 'inc-newest',
      botId: SHARED_BOT_ID
    })
    expect(resolveSessionCallerToken(oldest.token)).toBeNull()
    expect(resolveSessionCallerToken(newest.token)).toEqual(newest.binding)
    expect(getLatestCallerTokenForSessionLaunch(firstSession)).toBe(newest.token)

    for (let index = 0; index < 4_096; index += 1) {
      issueSessionCallerToken({
        orcaSessionId: `session-fill-2-${index}`,
        processIncarnation: `inc-2-${index}`,
        botId: SHARED_BOT_ID
      })
    }
    expect(resolveSessionCallerToken(newest.token)).toBeNull()
    expect(getLatestCallerTokenForSessionLaunch(firstSession)).toBeNull()
  })
})
