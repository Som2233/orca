// Case-table builders for Round 1 & Round 2 mandate and teammate admission tests.
import { join } from 'node:path'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { makeEnvelope } from './structured-session-read-mandate-stubs.test-support'
import {
  OTHER_BOT_LEASED_WORKER_SESSION_ID,
  OTHER_BOT_UNTOKENED_SESSION_ID,
  OTHER_BOT_WORKER_KEY,
  OTHER_WORKSPACE_KEY,
  OWNER_OTHER_WORKSPACE_SESSION_ID,
  OWNER_PRIVATE_KEY,
  SHARED_SESSION_ID,
  SHARED_UNTOKENED_SESSION_ID,
  SHARED_WORKER_KEY,
  SHARED_WORKSPACE_KEY,
  type MandateTestHarness
} from './structured-session-read-mandate.test-support'

export const UNPROTECTED_SESSION_ID = '99999999-8888-4777-8666-555555555555'
export const FRESH_SESSION_ID = '88888888-7777-4666-8555-444444444444'

export function buildNonSessionIdTokenFencedCalls(tempDir: string, otherBotWorkerKey: string) {
  const sharedScratchDir = join(
    tempDir,
    'chat-scratch',
    nativeChatScratchFolderName(SHARED_SESSION_ID)
  )
  const sharedScratch = `path:${sharedScratchDir}`
  const leasedScratch = `path:${join(tempDir, 'chat-scratch', nativeChatScratchFolderName(OTHER_BOT_LEASED_WORKER_SESSION_ID))}`
  return [
    {
      label: 'adoptCodexThreadNames-tokened',
      method: 'agentSession.adoptCodexThreadNames',
      params: { sessionIds: [UNPROTECTED_SESSION_ID, SHARED_SESSION_ID] }
    },
    {
      label: 'adoptCodexThreadNames-leased',
      method: 'agentSession.adoptCodexThreadNames',
      params: { sessionIds: [UNPROTECTED_SESSION_ID, OTHER_BOT_LEASED_WORKER_SESSION_ID] }
    },
    {
      label: 'restartContinue-wildcard-omitted',
      method: 'agentSession.restartContinue',
      params: {}
    },
    {
      label: 'restartResumableDismiss-wildcard-empty',
      method: 'agentSession.restartResumableDismiss',
      params: { sessionIds: [] }
    },
    { label: 'restartResume-wildcard-omitted', method: 'agentSession.restartResume', params: {} },
    {
      label: 'readVisualImage-scratchFolder-tokened',
      method: 'agentSession.readVisualImage',
      params: { scratchFolder: sharedScratch, src: 'shots/preview.png' }
    },
    {
      label: 'readVisualImage-scratchFolder-leased',
      method: 'agentSession.readVisualImage',
      params: { scratchFolder: leasedScratch, src: 'shots/preview.png' }
    },
    {
      label: 'files-read-path-scratch-tokened',
      method: 'files.read',
      params: { worktree: sharedScratch, relativePath: 'overview.html' }
    },
    {
      label: 'files-read-path-scratch-nested',
      method: 'files.read',
      params: {
        worktree: `path:${join(sharedScratchDir, 'deliverables')}`,
        relativePath: 'spec.md'
      }
    },
    {
      label: 'files-read-path-scratch-leased',
      method: 'files.read',
      params: { worktree: leasedScratch, relativePath: 'overview.html' }
    },
    {
      label: 'sleepWorkspace-bot-home',
      method: 'agentSession.sleepWorkspace',
      params: { workspaceId: SHARED_WORKSPACE_KEY }
    },
    {
      label: 'sleepWorkspace-leased-worker',
      method: 'agentSession.sleepWorkspace',
      params: { workspaceId: otherBotWorkerKey }
    },
    {
      label: 'antigravitySwarm-read-tokened',
      method: 'antigravitySwarm.read',
      params: { target: { kind: 'session', sessionId: SHARED_SESSION_ID } }
    },
    {
      label: 'antigravitySwarm-read-leased',
      method: 'antigravitySwarm.read',
      params: { target: { kind: 'session', sessionId: OTHER_BOT_LEASED_WORKER_SESSION_ID } }
    }
  ] as const
}

const simpleSessionMethods = [
  'agentSession.conversationOutline',
  'agentSession.signInEnv',
  'agentSession.accountUsage',
  'agentSession.commands',
  'agentSession.handoffStatus',
  'agentSession.close',
  'agentSession.regenerateName'
] as const

export function buildBlockedUnsharedSessionCalls(sessionId: string) {
  const envelope = makeEnvelope(sessionId)
  return [
    ...simpleSessionMethods.map((method) => ({ method, params: { sessionId } })),
    { method: 'agentSession.workflowAgentTranscript', params: { sessionId, agentId: 'worker-1' } },
    {
      method: 'agentSession.backgroundCommand',
      params: {
        sessionId,
        childWorkId: 'c-1',
        invocation: { invocationId: 'inv-1', generation: 1 }
      }
    },
    { method: 'agentSession.mcpAppDocument', params: { sessionId, itemId: 'item-1' } },
    {
      method: 'agentSession.mcpAppReadResource',
      params: { sessionId, itemId: 'item-1', uri: 'app://res' }
    },
    {
      method: 'agentSession.continuationContext',
      params: {
        sessionId,
        workspaceId: SHARED_WORKSPACE_KEY,
        expectedCursor: { epoch: 'ep-1', sequence: 1 }
      }
    },
    { method: 'agentSession.rewindCheckpoint', params: { sessionId, itemId: 'item-1' } },
    { method: 'agentSession.sendRecorded', params: { sessionId, clientMessageId: 'msg-1' } },
    { method: 'agentSession.rename', params: { sessionId, name: 'x' } },
    {
      method: 'agentSession.rewind',
      params: { envelope, itemId: 'item-1', expectedEpoch: 'ep-1' }
    },
    { method: 'agentSession.conversationCommand', params: { envelope, command: 'clear' } },
    { method: 'agentSession.threadGoal', params: { envelope, change: { kind: 'clear' } } },
    { method: 'agentSession.continueInterrupted', params: { sessionId, turnItemId: 'turn-1' } },
    {
      method: 'agentSession.cancelUsageLimitContinue',
      params: { sessionId, turnItemId: 'turn-1', resetsAt: 1_700_000_000 }
    },
    {
      method: 'agentSession.resumeUsageLimitContinue',
      params: { sessionId, turnItemId: 'turn-1', resetsAt: 1_700_000_000 }
    },
    { method: 'agentSession.skipAsyncQuestions', params: { sessionId, itemId: 'item-1' } },
    { method: 'agentSession.mcp', params: { sessionId, operation: { action: 'status' } } },
    {
      method: 'agentSession.mcpAppCallTool',
      params: { sessionId, itemId: 'item-1', name: 'tool-1', arguments: {} }
    },
    {
      method: 'agentSession.mcpAppSetModelContext',
      params: { sessionId, itemId: 'item-1', structuredContent: {} }
    },
    {
      method: 'agentSession.adoptCodexThreadNames',
      params: { sessionIds: [SHARED_UNTOKENED_SESSION_ID, sessionId] }
    },
    { method: 'antigravitySwarm.read', params: { target: { kind: 'session', sessionId } } }
  ] as const
}

export function buildBlockedUnsharedWorkspaceCalls() {
  return [
    { method: 'agentSession.sleepWorkspace', params: { workspaceId: OTHER_WORKSPACE_KEY } },
    { method: 'agentSession.sleepWorkspace', params: { workspaceId: OWNER_PRIVATE_KEY } },
    {
      method: 'agentSession.createSupport',
      params: { worktree: `id:${OTHER_WORKSPACE_KEY}`, agent: 'claude' }
    },
    {
      method: 'agentSession.createSupport',
      params: { worktree: `id:${OWNER_PRIVATE_KEY}`, agent: 'claude' }
    },
    {
      method: 'agentSession.continuationContext',
      params: {
        sessionId: SHARED_UNTOKENED_SESSION_ID,
        workspaceId: OTHER_WORKSPACE_KEY,
        expectedCursor: { epoch: 'ep-1', sequence: 1 }
      }
    },
    {
      method: 'agentSession.create',
      params: {
        envelope: makeEnvelope(FRESH_SESSION_ID, null),
        worktree: `id:${OTHER_WORKSPACE_KEY}`,
        agent: 'claude'
      }
    },
    {
      method: 'agentSession.create',
      params: {
        envelope: makeEnvelope(OTHER_BOT_UNTOKENED_SESSION_ID, null),
        worktree: `id:${SHARED_WORKSPACE_KEY}`,
        agent: 'claude'
      }
    },
    {
      method: 'agentSession.create',
      params: {
        envelope: makeEnvelope(FRESH_SESSION_ID, null),
        worktree: `id:${SHARED_WORKSPACE_KEY}`,
        agent: 'claude',
        forkFrom: { sessionId: OTHER_BOT_UNTOKENED_SESSION_ID, throughItemId: 'item-1' }
      }
    },
    {
      method: 'agentSession.ensure',
      params: {
        envelope: makeEnvelope(FRESH_SESSION_ID, null),
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: OWNER_PRIVATE_KEY,
          workspaceKind: 'git-worktree'
        },
        provider: 'claude',
        agent: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude' },
        runtimeKind: 'native',
        providerHandle: { kind: 'claude', sessionId: 'p-1', leafUuid: null }
      }
    }
  ] as const
}

export function buildBotShareAllowedReads(h: MandateTestHarness) {
  return [
    { method: 'agentSession.history', params: { sessionId: SHARED_SESSION_ID, direction: 'tail' } },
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
}

export function buildBotShareNotFoundReads(h: MandateTestHarness) {
  return [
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
}

export const MODEL_CATALOG_WORKSPACE_ALLOWED = [
  { agent: 'claude', worktree: `id:${SHARED_WORKSPACE_KEY}` },
  { agent: 'claude', worktree: `id:${SHARED_WORKER_KEY}` },
  { agent: 'claude', savedOnly: true },
  { agent: 'claude', sessionId: SHARED_SESSION_ID }
] as const

export const MODEL_CATALOG_WORKSPACE_DENIED = [
  { agent: 'claude', worktree: `id:${OTHER_WORKSPACE_KEY}` },
  { agent: 'claude', worktree: `id:${OWNER_PRIVATE_KEY}` },
  { agent: 'claude', worktree: `id:${OTHER_BOT_WORKER_KEY}` },
  { agent: 'claude', sessionId: OTHER_BOT_UNTOKENED_SESSION_ID },
  { agent: 'claude', sessionId: SHARED_SESSION_ID, worktree: `id:${OTHER_WORKSPACE_KEY}` }
] as const
