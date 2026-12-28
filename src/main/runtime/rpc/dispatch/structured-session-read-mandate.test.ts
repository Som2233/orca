import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SHARE_BY_ENVELOPE_SESSION } from '../../../../shared/bots/bot-share-rpc-methods'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import { RUNTIME_BINARY_CHANNELS_CAPABILITY } from '../../../../shared/remote-runtime/protocol/runtime-binary-channel'
import { resolveBinaryChannelCapabilities } from '../callers/runtime-client-capabilities'
import {
  clearSessionCallerTokenRegistry,
  getLatestCallerTokenBindingForSession,
  getLatestCallerTokenForSessionLaunch,
  hasIssuedCallerTokenForSession,
  issueSessionCallerToken,
  resolveRpcCallerActiveTurn,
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
  buildBlockedUnsharedSessionCalls,
  buildBlockedUnsharedWorkspaceCalls,
  buildBotShareAllowedReads,
  buildBotShareNotFoundReads,
  buildNonSessionIdTokenFencedCalls,
  FRESH_SESSION_ID,
  MODEL_CATALOG_WORKSPACE_ALLOWED,
  MODEL_CATALOG_WORKSPACE_DENIED
} from './structured-session-read-mandate-cases.test-support'
import {
  ALL_RPC_METHODS,
  BOT_SHARE_ACCOUNT_OPTIONS,
  BOT_SHARE_WORKSPACE_OPTIONS,
  buildAgentSessionMutations,
  buildRegisteredStubMethods,
  HOST_HUMAN_CALLERS,
  LOCAL_CLI_OPTIONS,
  makeEnvelope,
  PAIRED_CLI_AGENT_OPTIONS,
  PLUGIN_OPTIONS,
  REGISTERED_METHODS_BY_NAME
} from './structured-session-read-mandate-stubs.test-support'
import {
  BOT_SHARE_SCOPE,
  CLIENT_CAPABILITIES,
  createMandateTestHarness,
  M1_ONLY_WORKSPACE_KEY,
  OTHER_BOT_ID,
  OTHER_BOT_LEASED_WORKER_SESSION_ID,
  OTHER_BOT_SESSION_ID,
  OTHER_BOT_UNTOKENED_SESSION_ID,
  OTHER_BOT_WORKER_KEY,
  OWNER_OTHER_WORKSPACE_SESSION_ID,
  SHARED_BOT_ID,
  SHARED_SESSION_ID,
  SHARED_UNTOKENED_SESSION_ID,
  SHARED_WORKER_KEY,
  SHARED_WORKER_SESSION_ID,
  SHARED_WORKSPACE_KEY,
  type MandateTestHarness
} from './structured-session-read-mandate.test-support'

let h: MandateTestHarness

const call = (
  harness: MandateTestHarness,
  id: string,
  method: string,
  params: unknown,
  options: Parameters<MandateTestHarness['dispatcher']['dispatch']>[1],
  extra?: Partial<Parameters<MandateTestHarness['dispatcher']['dispatch']>[0]>
) => harness.dispatcher.dispatch({ id, authToken: '', method, params, ...extra }, options)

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

  it('classifies every registered SHARE_BY_ENVELOPE_SESSION, state-mutating agentSession, and agentSession.mcp non-status branch as write', () => {
    const envelopeSessionMethods = ALL_RPC_METHODS.filter(
      (method) => method.share === SHARE_BY_ENVELOPE_SESSION
    )
    expect(envelopeSessionMethods.length).toBeGreaterThan(0)
    for (const method of envelopeSessionMethods) {
      expect(isWriteRpcMethod(method.name, {}), `${method.name} must be write`).toBe(true)
      expect(isBotShareHumanUiChatReadMethod(method.name), method.name).toBe(false)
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
      expect(REGISTERED_METHODS_BY_NAME.has(extraWriteMethod), extraWriteMethod).toBe(true)
      expect(isWriteRpcMethod(extraWriteMethod, {}), extraWriteMethod).toBe(true)
      expect(isBotShareHumanUiChatReadMethod(extraWriteMethod), extraWriteMethod).toBe(false)
    }

    // B-R2-01: agentSession.mcp is default-deny write; only operation.action === 'status' is read-only.
    expect(isBotShareHumanUiChatReadMethod('agentSession.mcp')).toBe(false)
    expect(
      isWriteRpcMethod('agentSession.mcp', {
        sessionId: SHARED_SESSION_ID,
        operation: { action: 'status' }
      })
    ).toBe(false)
    for (const writeParams of [
      { sessionId: SHARED_SESSION_ID, operation: { action: 'toggle', server: 's', enabled: true } },
      { sessionId: SHARED_SESSION_ID, operation: { action: 'signIn', server: 's' } },
      {
        sessionId: SHARED_SESSION_ID,
        operation: { action: 'finishSignIn', server: 's', callbackUrl: 'https://example.com/cb' }
      },
      { sessionId: SHARED_SESSION_ID, operation: { action: 'reconnect', server: 's' } },
      { sessionId: SHARED_SESSION_ID },
      { sessionId: SHARED_SESSION_ID, operation: null },
      { sessionId: SHARED_SESSION_ID, operation: {} },
      { sessionId: SHARED_SESSION_ID, operation: { action: 'unknown' } },
      null
    ]) {
      expect(isWriteRpcMethod('agentSession.mcp', writeParams), JSON.stringify(writeParams)).toBe(
        true
      )
    }
  })
})

describe('structured session read mandate guard', () => {
  it('allows host desktop, paired desktop, and mobile human UI callers to load history and subscribe to sessions with an issued caller token and active lease', async () => {
    for (const { label, options } of HOST_HUMAN_CALLERS) {
      expect(
        await call(
          h,
          `${label}-history`,
          'agentSession.history',
          { sessionId: SHARED_SESSION_ID, direction: 'tail' },
          options
        ),
        `${label} history`
      ).toMatchObject({
        ok: true,
        result: { ok: true, params: { sessionId: SHARED_SESSION_ID, direction: 'tail' } }
      })
      expect(
        await h.dispatchStream(
          {
            id: `${label}-subscribe`,
            authToken: '',
            method: 'agentSession.subscribe',
            params: { sessionId: SHARED_SESSION_ID }
          },
          options
        ),
        `${label} subscribe`
      ).toEqual([
        expect.objectContaining({
          ok: true,
          streaming: true,
          result: { type: 'snapshot', params: { sessionId: SHARED_SESSION_ID } }
        })
      ])
    }
  })

  it('allows human bot-share UI callers to read shared chats, worker chats, visuals, deliverables, and attachments while blocking cross-bot, cross-workspace, scratchFolder, and write calls', async () => {
    const allowedReadCalls = buildBotShareAllowedReads(h)
    const notFoundBlocks = buildBotShareNotFoundReads(h)

    for (const [tier, options] of [
      ['account-tier', BOT_SHARE_ACCOUNT_OPTIONS],
      ['workspace-tier', BOT_SHARE_WORKSPACE_OPTIONS]
    ] as const) {
      for (const { method, params } of allowedReadCalls) {
        expect(
          await call(h, `share-${tier}-${method}`, method, params, options),
          `${tier} ${method}`
        ).toMatchObject({ ok: true })
      }
      expect(
        await h.dispatchStream(
          {
            id: `share-${tier}-subscribe`,
            authToken: '',
            method: 'agentSession.subscribe',
            params: { sessionId: SHARED_SESSION_ID }
          },
          options
        ),
        `${tier} subscribe`
      ).toEqual([expect.objectContaining({ ok: true, streaming: true })])
    }

    expect(
      await call(
        h,
        'share-workspace-worker-history',
        'agentSession.history',
        { sessionId: SHARED_WORKER_SESSION_ID, direction: 'tail' },
        BOT_SHARE_WORKSPACE_OPTIONS
      )
    ).toMatchObject({ ok: true })
    expect(
      await call(
        h,
        'share-workspace-worker-attachment',
        'agentSessionAttachment.read',
        { path: h.attachmentPaths.sharedWorker },
        BOT_SHARE_WORKSPACE_OPTIONS
      )
    ).toMatchObject({ ok: true })

    for (const [tier, options] of [
      ['account-tier', BOT_SHARE_ACCOUNT_OPTIONS],
      ['workspace-tier', BOT_SHARE_WORKSPACE_OPTIONS]
    ] as const) {
      for (const sessionId of [OTHER_BOT_SESSION_ID, OTHER_BOT_LEASED_WORKER_SESSION_ID]) {
        expect(
          await call(
            h,
            `share-${tier}-cross-bot-${sessionId}`,
            'agentSession.history',
            { sessionId, direction: 'tail' },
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
          await call(h, `share-${tier}-${label}`, method, params, options),
          `${tier} ${label}`
        ).toMatchObject({ ok: false, error: { code: 'not_found', message: 'session_not_found' } })
      }
    }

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

    for (const [id, method, params, pattern] of [
      [
        'share-rename',
        'agentSession.rename',
        { sessionId: SHARED_SESSION_ID, name: 'tampered' },
        /caller token/i
      ],
      [
        'share-bots-update',
        'bots.update',
        { botId: SHARED_BOT_ID, updates: { name: 'Tampered' } },
        /M1_READ_AND_REPORT/
      ],
      [
        'share-browser-goto',
        'browser.goto',
        { url: 'https://example.com', worktree: 'wt-1' },
        /M1_READ_AND_REPORT/
      ]
    ] as const) {
      expect(await call(h, id, method, params, BOT_SHARE_WORKSPACE_OPTIONS), id).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(pattern) }
      })
    }
  })

  it('fences SHARE_BY_ENVELOPE_SESSION and state-mutating agentSession methods for CLI agents without tokens and for bot-share callers under M1 read-only mandate', async () => {
    for (const { method, params } of buildAgentSessionMutations(SHARED_SESSION_ID)) {
      expect(
        await call(h, `local-cli-${method}`, method, params, LOCAL_CLI_OPTIONS),
        `local CLI ${method}`
      ).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/caller token/i) }
      })
      expect(
        await call(h, `paired-cli-${method}`, method, params, PAIRED_CLI_AGENT_OPTIONS),
        `paired CLI ${method}`
      ).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/caller token/i) }
      })
    }
    for (const { method, params } of buildAgentSessionMutations(SHARED_UNTOKENED_SESSION_ID)) {
      expect(
        await call(h, `bot-share-m1-${method}`, method, params, BOT_SHARE_WORKSPACE_OPTIONS),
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
    const baseHistory = {
      authToken: '',
      method: 'agentSession.history',
      params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
    }
    const fencedHistoryCalls = [
      {
        label: 'local-cli',
        request: { ...baseHistory, id: 'cli-history' },
        options: LOCAL_CLI_OPTIONS
      },
      {
        label: 'paired-cli-binary-channel',
        request: { ...baseHistory, id: 'paired-agent-binary-channel-history' },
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
        request: { ...baseHistory, id: 'plugin-bot-share-history' },
        options: {
          ...BOT_SHARE_WORKSPACE_OPTIONS,
          clientId: 'teammate-plugin',
          pairedDeviceId: 'teammate-plugin',
          plugin: { key: 'third-party.plugin', name: 'Third Party Plugin' }
        }
      },
      {
        label: 'forged-token-bot-share',
        request: {
          ...baseHistory,
          id: 'forged-token-history',
          sessionCallerToken: 'forged-caller-token'
        },
        options: BOT_SHARE_WORKSPACE_OPTIONS
      },
      {
        label: 'compat-evidence-bot-share',
        request: {
          ...baseHistory,
          id: 'compat-evidence-history',
          orchestrationCompatibilityEvidence: { agentSessionId: SHARED_SESSION_ID }
        },
        options: BOT_SHARE_WORKSPACE_OPTIONS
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
        LOCAL_CLI_OPTIONS
      )
    ).toEqual([
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ message: expect.stringMatching(/caller token/i) })
      })
    ])
    for (const [params, expected] of [
      [
        { sessionId: SHARED_SESSION_ID, file: 'overview.html', m3GrantToken: 'forged-m3-grant' },
        /caller token|m3|grant/i
      ],
      [
        { sessionId: SHARED_SESSION_ID, file: 'overview.html', resourceKey: 'res:other' },
        /caller token|resource/i
      ]
    ] as const) {
      expect(() =>
        enforceRpcDispatcherMandateGateway(h.runtime, 'agentSession.readVisual', params, {
          callerScope: BOT_SHARE_SCOPE,
          transportCaller: { kind: 'paired-device', deviceId: 'teammate-desktop-1' }
        })
      ).toThrow(expected)
    }
  })
})

describe('Round 2 mandate & teammate admission hardening (B-R2-01..m-R2-01)', () => {
  it('m-R2-01 & B-R2-01: tolerates partial host stubs in resolveRpcCallerActiveTurn and enforces M1 on valid-token CLI reads vs agentSession.mcp mutations', async () => {
    expect(
      resolveRpcCallerActiveTurn(
        SHARED_SESSION_ID,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests defensive runtime guard against partial host stubs.
        {} as unknown as Parameters<typeof resolveRpcCallerActiveTurn>[1]
      )
    ).toEqual({ structured: false, activeTurnId: null })
    expect(resolveRpcCallerActiveTurn(SHARED_SESSION_ID)).toEqual({
      structured: true,
      activeTurnId: `turn-${SHARED_SESSION_ID}`
    })

    for (const { method, params } of [
      {
        method: 'agentSession.history',
        params: { sessionId: SHARED_SESSION_ID, direction: 'tail' }
      },
      {
        method: 'agentSession.mcp',
        params: { sessionId: SHARED_SESSION_ID, operation: { action: 'status' } }
      }
    ] as const) {
      expect(
        await call(h, `valid-cli-${method}`, method, params, LOCAL_CLI_OPTIONS, {
          sessionCallerToken: h.callerTokens.shared
        }),
        `valid CLI read ${method}`
      ).toMatchObject({ ok: true })
    }

    for (const operation of [
      { action: 'toggle', server: 'srv', enabled: true },
      { action: 'signIn', server: 'srv' },
      { action: 'finishSignIn', server: 'srv', callbackUrl: 'https://example.com/callback' },
      { action: 'reconnect', server: 'srv' }
    ] as const) {
      expect(
        await call(
          h,
          `valid-cli-mcp-${operation.action}`,
          'agentSession.mcp',
          { sessionId: SHARED_SESSION_ID, operation },
          LOCAL_CLI_OPTIONS,
          { sessionCallerToken: h.callerTokens.shared }
        ),
        `valid CLI mcp ${operation.action}`
      ).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
      })
    }
    for (const malformedParams of [
      { sessionId: SHARED_SESSION_ID },
      { sessionId: SHARED_SESSION_ID, operation: { action: 'bogus' } }
    ]) {
      expect(() =>
        enforceRpcDispatcherMandateGateway(h.runtime, 'agentSession.mcp', malformedParams, {
          request: { sessionCallerToken: h.callerTokens.shared }
        })
      ).toThrow(/M1_READ_AND_REPORT/)
    }
  })

  it('B-R2-02: fences credential-less CLI and plugins across plural sessionIds, wildcard restarts, scratchFolder/path: scratch, workspaceId, and swarm target.sessionId while keeping host human UI exempt', async () => {
    const swarmSub = (id: string, sessionId = SHARED_SESSION_ID) => ({
      id,
      authToken: '',
      method: 'antigravitySwarm.subscribe',
      params: { target: { kind: 'session', sessionId } }
    })
    const m1OnlyCalls = [
      ['sleep', 'agentSession.sleepWorkspace', { workspaceId: M1_ONLY_WORKSPACE_KEY }],
      [
        'create',
        'agentSession.create',
        {
          envelope: makeEnvelope(FRESH_SESSION_ID, null),
          worktree: `id:${M1_ONLY_WORKSPACE_KEY}`,
          agent: 'claude'
        }
      ]
    ] as const
    const tokenFencedCalls = buildNonSessionIdTokenFencedCalls(h.tempDir, OTHER_BOT_WORKER_KEY)
    for (const [callerLabel, options] of [
      ['local-cli', LOCAL_CLI_OPTIONS],
      ['paired-cli', PAIRED_CLI_AGENT_OPTIONS],
      ['plugin', PLUGIN_OPTIONS]
    ] as const) {
      for (const { label, method, params } of tokenFencedCalls) {
        expect(
          await call(h, `${callerLabel}-${label}`, method, params, options),
          `${callerLabel} ${label}`
        ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/caller token/i) } })
      }
      expect(
        await h.dispatchStream(swarmSub(`${callerLabel}-swarm-sub`), options),
        `${callerLabel} swarm subscribe`
      ).toEqual([
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ message: expect.stringMatching(/caller token/i) })
        })
      ])
      for (const [tag, method, params] of m1OnlyCalls) {
        expect(
          await call(h, `${callerLabel}-${tag}-m1`, method, params, options),
          `${callerLabel} ${method} M1-only bot home`
        ).toMatchObject({
          ok: false,
          error: { message: expect.stringMatching(/M1_READ_AND_REPORT/) }
        })
      }
    }

    for (const { label, options } of HOST_HUMAN_CALLERS.slice(0, 2)) {
      for (const { label: caseLabel, method, params } of tokenFencedCalls) {
        expect(
          await call(h, `human-${label}-${caseLabel}`, method, params, options),
          `host human ${label} ${caseLabel}`
        ).toMatchObject({ ok: true })
      }
      expect(
        await h.dispatchStream(swarmSub(`human-${label}-swarm-sub`), options),
        `host human ${label} swarm subscribe`
      ).toEqual([expect.objectContaining({ ok: true, streaming: true })])
    }
  })

  it('B-R2-03: blocks workspace-tier teammates from cross-bot and owner-private not-shared scoped agentSession.* and antigravitySwarm.* methods with session_not_found', async () => {
    // M2 shared bot lets writes reach admitTeammateCall so workspace/session admission is verified directly.
    const m2 = await createMandateTestHarness(buildRegisteredStubMethods(), {
      sharedBotTier: 'M2_REVERSIBLE_ROUTINE'
    })
    try {
      // Revoke OTHER_BOT_SESSION_ID token so sleepWorkspace(OTHER_WORKSPACE_KEY) reaches admitTeammateCall too.
      revokeCallerTokensForSession(OTHER_BOT_SESSION_ID)
      for (const sid of [OTHER_BOT_UNTOKENED_SESSION_ID, OWNER_OTHER_WORKSPACE_SESSION_ID]) {
        for (const { method, params } of buildBlockedUnsharedSessionCalls(sid)) {
          expect(
            await call(
              m2,
              `tm-block-${method}-${sid}`,
              method,
              params,
              BOT_SHARE_WORKSPACE_OPTIONS
            ),
            `blocked ${method} for ${sid}`
          ).toMatchObject({ ok: false, error: { code: 'not_found', message: 'session_not_found' } })
        }
        expect(
          await m2.dispatchStream(
            {
              id: `tm-block-swarm-sub-${sid}`,
              authToken: '',
              method: 'antigravitySwarm.subscribe',
              params: { target: { kind: 'session', sessionId: sid } }
            },
            BOT_SHARE_WORKSPACE_OPTIONS
          ),
          `blocked antigravitySwarm.subscribe for ${sid}`
        ).toEqual([
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code: 'not_found', message: 'session_not_found' })
          })
        ])
      }
      for (const { method, params } of buildBlockedUnsharedWorkspaceCalls()) {
        expect(
          await call(m2, `tm-ws-block-${method}`, method, params, BOT_SHARE_WORKSPACE_OPTIONS),
          `blocked workspace ${method}`
        ).toMatchObject({ ok: false, error: { code: 'not_found', message: 'session_not_found' } })
      }
      for (const { method, params } of [
        { method: 'agentSession.agents', params: {} },
        {
          method: 'agentSession.conversationOutline',
          params: { sessionId: SHARED_UNTOKENED_SESSION_ID }
        },
        {
          method: 'agentSession.createSupport',
          params: { worktree: `id:${SHARED_WORKSPACE_KEY}`, agent: 'claude' }
        },
        { method: 'agentSession.sleepWorkspace', params: { workspaceId: SHARED_WORKER_KEY } },
        {
          method: 'agentSession.create',
          params: {
            envelope: makeEnvelope(FRESH_SESSION_ID, null),
            worktree: `id:${SHARED_WORKER_KEY}`,
            agent: 'claude'
          }
        }
      ] as const) {
        expect(
          await call(m2, `tm-allow-${method}`, method, params, BOT_SHARE_WORKSPACE_OPTIONS),
          `allowed in-scope ${method}`
        ).toMatchObject({
          ok: true
        })
      }
    } finally {
      m2.dispose()
    }
  })

  it('M-R2-01: allows workspace-tier teammates to call session-less agentSession.modelCatalog for shared workspaces or savedOnly, blocks cross-bot/private worktrees, and preserves account-tier and readVisualImage strictness', async () => {
    const notFound = { ok: false, error: { code: 'not_found', message: 'session_not_found' } }
    for (const params of MODEL_CATALOG_WORKSPACE_ALLOWED) {
      expect(
        await call(h, 'mc-ok', 'agentSession.modelCatalog', params, BOT_SHARE_WORKSPACE_OPTIONS),
        `workspace-tier modelCatalog allowed ${JSON.stringify(params)}`
      ).toMatchObject({ ok: true })
    }
    for (const [label, opts, list] of [
      ['workspace-tier', BOT_SHARE_WORKSPACE_OPTIONS, MODEL_CATALOG_WORKSPACE_DENIED],
      [
        'account-tier',
        BOT_SHARE_ACCOUNT_OPTIONS,
        [
          { agent: 'claude', savedOnly: true },
          { agent: 'claude', worktree: `id:${SHARED_WORKSPACE_KEY}` }
        ]
      ]
    ] as const) {
      for (const params of list) {
        expect(
          await call(h, `mc-deny-${label}`, 'agentSession.modelCatalog', params, opts),
          `${label} modelCatalog denied ${JSON.stringify(params)}`
        ).toMatchObject(notFound)
      }
    }
    expect(
      await call(
        h,
        'rvi-no-session-deny',
        'agentSession.readVisualImage',
        { scratchFolder: `path:${join(h.tempDir, 'any-scratch')}`, src: 'shots/preview.png' },
        BOT_SHARE_WORKSPACE_OPTIONS
      )
    ).toMatchObject(notFound)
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
