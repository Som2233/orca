// Registered RPC stub builders and caller option fixtures for structured-session-read-mandate.test.ts.
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { BotCapabilityBundle } from '../../../../shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { BotShareCallerScope } from '../callers/rpc-caller-scope'
import type { RpcAnyMethodDeclaration, RpcMethod, RpcStreamingMethod } from '../core'
import { loadAllRpcMethods } from '../methods/rpc-method-registry'

export const SHARED_BOT_ID = 'bot-shared-chat'
export const TEAMMATE_ACCOUNT_ID = 'acct-teammate-1'
export const BOT_SHARE_ACCOUNT_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: SHARED_BOT_ID,
  accountId: TEAMMATE_ACCOUNT_ID
}
export const BOT_SHARE_SCOPE: BotShareCallerScope = {
  ...BOT_SHARE_ACCOUNT_SCOPE,
  workspaceTier: true
}
export const CLIENT_CAPABILITIES = [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]

export const ALL_RPC_METHODS = await loadAllRpcMethods()
export const REGISTERED_METHODS_BY_NAME: ReadonlyMap<string, RpcAnyMethodDeclaration> = new Map<
  string,
  RpcAnyMethodDeclaration
>(ALL_RPC_METHODS.map((method) => [method.name, method]))

const UNARY_STUB_NAMES = [
  'agentSession.accountUsage',
  'agentSession.adoptCodexThreadNames',
  'agentSession.agents',
  'agentSession.backgroundCommand',
  'agentSession.cancel',
  'agentSession.cancelUsageLimitContinue',
  'agentSession.close',
  'agentSession.commands',
  'agentSession.continuationContext',
  'agentSession.continueInterrupted',
  'agentSession.conversationCommand',
  'agentSession.conversationOutline',
  'agentSession.create',
  'agentSession.createSupport',
  'agentSession.delete',
  'agentSession.ensure',
  'agentSession.handoffStatus',
  'agentSession.history',
  'agentSession.mcp',
  'agentSession.mcpAppCallTool',
  'agentSession.mcpAppDocument',
  'agentSession.mcpAppReadResource',
  'agentSession.mcpAppSetModelContext',
  'agentSession.modelCatalog',
  'agentSession.readDeliverableArtifact',
  'agentSession.readVisual',
  'agentSession.readVisualImage',
  'agentSession.regenerateName',
  'agentSession.rename',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.restartContinue',
  'agentSession.restartResumableDismiss',
  'agentSession.restartResume',
  'agentSession.resumeUsageLimitContinue',
  'agentSession.rewind',
  'agentSession.rewindCheckpoint',
  'agentSession.send',
  'agentSession.sendRecorded',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.signInEnv',
  'agentSession.skipAsyncQuestions',
  'agentSession.sleepWorkspace',
  'agentSession.threadGoal',
  'agentSession.workflowAgentTranscript',
  'agentSessionAttachment.read',
  'agentSessionAttachment.readTextChunk',
  'agentSessionAttachment.uploadStart',
  'antigravitySwarm.read',
  'bots.update',
  'browser.goto',
  'files.read'
] as const

const STREAMING_STUB_NAMES = ['agentSession.subscribe', 'antigravitySwarm.subscribe'] as const

export function makeEnvelope(sessionId: string, expectedRuntimeFence: number | null = 1) {
  return {
    sessionId,
    clientOperationId: 'op-1',
    expectedRuntimeFence,
    payloadFingerprint: 'a'.repeat(64)
  }
}

export function buildAgentSessionMutations(sessionId: string) {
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

export function buildRegisteredStubMethods(): (RpcMethod | RpcStreamingMethod)[] {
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
  for (const name of STREAMING_STUB_NAMES) {
    const sub = REGISTERED_METHODS_BY_NAME.get(name)
    if (!sub || !('stream' in sub) || !sub.stream) {
      throw new Error(`Expected streaming RPC method: ${name}`)
    }
    methods.push({
      name: sub.name,
      permission: sub.permission,
      share: sub.share,
      params: sub.params,
      stream: true,
      handler: async (params, _ctx, emit) => void emit({ type: 'snapshot', params })
    })
  }
  return methods
}

export const HOST_HUMAN_CALLERS = [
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
] as const

export const LOCAL_CLI_OPTIONS = {
  clientId: 'local-cli',
  caller: LOCAL_CLI_RPC_CALLER,
  clientCapabilities: CLIENT_CAPABILITIES
}

export const PAIRED_CLI_AGENT_OPTIONS = {
  clientId: 'paired-cli-agent',
  clientKind: 'runtime' as const,
  pairedDeviceId: 'paired-cli-agent',
  callerScope: { kind: 'runtime-paired' as const, grants: [] },
  clientCapabilities: [...CLIENT_CAPABILITIES, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
}

export const PLUGIN_OPTIONS = {
  clientId: 'third-party-plugin',
  clientKind: 'runtime' as const,
  plugin: { key: 'third-party.plugin', name: 'Third Party Plugin' },
  clientCapabilities: CLIENT_CAPABILITIES
}

export const BOT_SHARE_ACCOUNT_OPTIONS = {
  clientId: 'teammate-desktop-1',
  clientKind: 'runtime' as const,
  pairedDeviceId: 'teammate-desktop-1',
  callerScope: BOT_SHARE_ACCOUNT_SCOPE,
  clientCapabilities: CLIENT_CAPABILITIES
}

export const BOT_SHARE_WORKSPACE_OPTIONS = {
  clientId: 'teammate-desktop-1',
  clientKind: 'runtime' as const,
  pairedDeviceId: 'teammate-desktop-1',
  callerScope: BOT_SHARE_SCOPE,
  clientCapabilities: CLIENT_CAPABILITIES
}

export async function installActiveMandateBundle(
  db: OrchestrationDb,
  userDataPath: string,
  botId: string,
  maxMandateTier: BotCapabilityBundle['policyAndProbes']['maxMandateTier']
): Promise<void> {
  const store = new BotCapabilityBundleStore(db, { userDataPath })
  const proposed = await store.proposeCapabilityBundle({
    bundle: {
      schemaVersion: 3,
      botId,
      routingCard: { summary: 'Test bot', accepts: ['chat'], excludes: [], slaTier: 'routine_ops' },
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
  })
  db.db
    .prepare(
      `UPDATE security_approval_requests SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ? WHERE approval_id = ?`
    )
    .run(1_700_000_000_000, proposed.approvalId)
  await store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
}
