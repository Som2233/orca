// Shared harness fixture for structured-session-read-mandate.test.ts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { BotCapabilityBundle } from '../../../../shared/bot-capabilities/bot-capabilities-types'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../../../shared/bots/bot-acts-for'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { acquireFencedResourceLease } from '../../../bots/execution-surface-provisioner'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RpcMethod, RpcResponse, RpcStreamingMethod } from '../core'
import { RpcDispatcher } from '../dispatcher'
import {
  clearSessionCallerTokenRegistry,
  issueSessionCallerToken
} from './caller-session-token-registry'
import {
  BOT_SHARE_ACCOUNT_SCOPE,
  BOT_SHARE_SCOPE,
  CLIENT_CAPABILITIES,
  installActiveMandateBundle,
  SHARED_BOT_ID,
  TEAMMATE_ACCOUNT_ID
} from './structured-session-read-mandate-stubs.test-support'

export {
  BOT_SHARE_ACCOUNT_SCOPE,
  BOT_SHARE_SCOPE,
  CLIENT_CAPABILITIES,
  SHARED_BOT_ID,
  TEAMMATE_ACCOUNT_ID
}
export const OTHER_BOT_ID = 'bot-other-chat'
export const M1_ONLY_BOT_ID = 'bot-m1-unleased'
export const SHARED_SESSION_ID = '11111111-2222-4333-8444-555555555555'
export const SHARED_UNTOKENED_SESSION_ID = '12121212-2222-4333-8444-555555555555'
export const SHARED_WORKER_SESSION_ID = '13131313-2222-4333-8444-555555555555'
export const OWNER_PRIVATE_SESSION_ID = '22222222-3333-4444-8555-666666666666'
export const OWNER_OTHER_WORKSPACE_SESSION_ID = '23232323-3333-4444-8555-666666666666'
export const OTHER_BOT_SESSION_ID = '44444444-5555-4666-8777-888888888888'
export const OTHER_BOT_UNTOKENED_SESSION_ID = '45454545-5555-4666-8777-888888888888'
export const OTHER_BOT_LEASED_WORKER_SESSION_ID = '46464646-5555-4666-8777-888888888888'

export const SHARED_WORKSPACE_KEY = folderWorkspaceKey('home-shared-chat')
export const SHARED_WORKER_KEY = worktreeWorkspaceKey('repo-shared::/work/shared-worker')
export const OTHER_WORKSPACE_KEY = folderWorkspaceKey('home-other-chat')
export const OTHER_BOT_WORKER_KEY = worktreeWorkspaceKey('repo-other::/work/other-worker')
export const OWNER_PRIVATE_KEY = worktreeWorkspaceKey('repo-owner::/work/owner-private')
export const M1_ONLY_WORKSPACE_KEY = folderWorkspaceKey('home-m1-unleased')

const TEAMMATE_ASKER: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: TEAMMATE_ACCOUNT_ID,
  workspaceId: null,
  role: 'member'
}

export type MandateTestHarness = {
  tempDir: string
  db: OrchestrationDb
  runtime: OrcaRuntimeService
  dispatcher: RpcDispatcher
  callerTokens: { shared: string; ownerPrivate: string; otherBot: string }
  attachmentPaths: {
    shared: string
    sharedWorker: string
    otherBot: string
    ownerPrivateWorkspace: string
  }
  dispatchStream: (
    request: Parameters<RpcDispatcher['dispatchStreamingObjects']>[0],
    options: Parameters<RpcDispatcher['dispatchStreamingObjects']>[2]
  ) => Promise<RpcResponse[]>
  dispose: () => void
}

export async function createMandateTestHarness(
  methods: readonly (RpcMethod | RpcStreamingMethod)[],
  options: { sharedBotTier?: BotCapabilityBundle['policyAndProbes']['maxMandateTier'] } = {}
): Promise<MandateTestHarness> {
  const tempDir = mkdtempSync(join(tmpdir(), 'orca-session-read-mandate-'))
  const db = new OrchestrationDb(join(tempDir, 'orchestration.db'))
  const runtime = new OrcaRuntimeService()
  Object.assign(runtime, { getOrchestrationDb: () => db, getExistingOrchestrationDb: () => db })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockRejectedValue(new Error('installed'))
  vi.spyOn(runtime, 'restoreStructuredAgentSessionTabs').mockResolvedValue(undefined)
  const shareRow = {
    kind: 'account' as const,
    shareId: 'share-teammate-1',
    accountId: TEAMMATE_ACCOUNT_ID,
    name: 'Teammate',
    email: 'teammate@example.com',
    addedAt: 1,
    acceptedAt: 2
  }
  vi.spyOn(runtime.bots, 'list').mockReturnValue([
    makeTestBot({
      id: SHARED_BOT_ID,
      folderWorkspaceId: 'home-shared-chat',
      chatSessionId: OWNER_PRIVATE_SESSION_ID,
      shares: [shareRow]
    }),
    makeTestBot({
      id: OTHER_BOT_ID,
      folderWorkspaceId: 'home-other-chat',
      chatSessionId: OTHER_BOT_SESSION_ID
    }),
    makeTestBot({
      id: M1_ONLY_BOT_ID,
      folderWorkspaceId: 'home-m1-unleased',
      chatSessionId: '56565656-5555-4666-8777-888888888888'
    })
  ])

  const makeWsSet = (homeKey: WorkspaceKey, workerKey: WorkspaceKey, repo: string) => ({
    homeKey,
    keys: new Set<WorkspaceKey>([homeKey, workerKey]),
    repoIds: new Set([repo]),
    groupIds: new Set<string>()
  })
  const wsSets = new Map([
    [SHARED_BOT_ID, makeWsSet(SHARED_WORKSPACE_KEY, SHARED_WORKER_KEY, 'repo-shared')],
    [OTHER_BOT_ID, makeWsSet(OTHER_WORKSPACE_KEY, OTHER_BOT_WORKER_KEY, 'repo-other')]
  ])
  vi.spyOn(runtime, 'readAgentWorkspaceSet').mockImplementation(
    async (botId: string) => wsSets.get(botId) ?? null
  )

  for (const [sid, actsFor] of [
    [SHARED_SESSION_ID, [TEAMMATE_ASKER]],
    [SHARED_UNTOKENED_SESSION_ID, [TEAMMATE_ASKER]],
    [OWNER_PRIVATE_SESSION_ID, [...OWNER_ACTS_FOR]],
    [OTHER_BOT_SESSION_ID, [...OWNER_ACTS_FOR]]
  ] as const) {
    db.recordBotConversationActsFor(sid, { actsFor: [...actsFor] })
  }

  const sessionWorkspaces = new Map<string, string>([
    [SHARED_SESSION_ID, SHARED_WORKSPACE_KEY],
    [SHARED_UNTOKENED_SESSION_ID, SHARED_WORKSPACE_KEY],
    [SHARED_WORKER_SESSION_ID, SHARED_WORKER_KEY],
    [OWNER_PRIVATE_SESSION_ID, SHARED_WORKSPACE_KEY],
    [OWNER_OTHER_WORKSPACE_SESSION_ID, OWNER_PRIVATE_KEY],
    [OTHER_BOT_SESSION_ID, OTHER_WORKSPACE_KEY],
    [OTHER_BOT_UNTOKENED_SESSION_ID, OTHER_WORKSPACE_KEY],
    [OTHER_BOT_LEASED_WORKER_SESSION_ID, OTHER_BOT_WORKER_KEY]
  ])
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies store, hasSession, and publishedWork used by admission and fencing guards.
    {
      hasSession: (id: string) => sessionWorkspaces.has(id),
      publishedWork: (id: string) =>
        sessionWorkspaces.has(id) ? { activeTurn: { turnId: `turn-${id}` } } : undefined,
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

  const attachmentsRoot = join(tempDir, 'attachments')
  const attachmentDefs = [
    ['shared', 'aaaaaaaa-1111-4111-8111-111111111111', 'shared.png', SHARED_SESSION_ID],
    [
      'sharedWorker',
      'bbbbbbbb-2222-4222-8222-222222222222',
      'worker.png',
      SHARED_WORKER_SESSION_ID
    ],
    [
      'otherBot',
      'cccccccc-3333-4333-8333-333333333333',
      'other.png',
      OTHER_BOT_UNTOKENED_SESSION_ID
    ],
    [
      'ownerPrivateWorkspace',
      'dddddddd-4444-4444-8444-444444444444',
      'private.png',
      OWNER_OTHER_WORKSPACE_SESSION_ID
    ]
  ] as const
  const attachmentPaths = {
    shared: join(attachmentsRoot, attachmentDefs[0][1], attachmentDefs[0][2]),
    sharedWorker: join(attachmentsRoot, attachmentDefs[1][1], attachmentDefs[1][2]),
    otherBot: join(attachmentsRoot, attachmentDefs[2][1], attachmentDefs[2][2]),
    ownerPrivateWorkspace: join(attachmentsRoot, attachmentDefs[3][1], attachmentDefs[3][2])
  }
  const claims = new Map<string, string[]>(attachmentDefs.map(([, id, , sid]) => [id, [sid]]))
  setAgentSessionAttachmentStore(
    new AgentSessionAttachmentStore(attachmentsRoot, {
      hasSession: () => true,
      claimingSessions: async (uploadId) => claims.get(uploadId) ?? []
    }),
    async () => {}
  )

  await installActiveMandateBundle(
    db,
    tempDir,
    SHARED_BOT_ID,
    options.sharedBotTier ?? 'M1_READ_AND_REPORT'
  )
  await installActiveMandateBundle(db, tempDir, M1_ONLY_BOT_ID, 'M1_READ_AND_REPORT')
  const sharedToken = issueSessionCallerToken({
    orcaSessionId: SHARED_SESSION_ID,
    processIncarnation: `inc-${SHARED_SESSION_ID}`,
    botId: SHARED_BOT_ID
  }).token
  const ownerPrivateToken = issueSessionCallerToken({
    orcaSessionId: OWNER_PRIVATE_SESSION_ID,
    processIncarnation: `inc-${OWNER_PRIVATE_SESSION_ID}`,
    botId: SHARED_BOT_ID
  }).token
  const otherBotToken = issueSessionCallerToken({
    orcaSessionId: OTHER_BOT_SESSION_ID,
    processIncarnation: `inc-${OTHER_BOT_SESSION_ID}`,
    botId: OTHER_BOT_ID
  }).token
  for (const [askId, dispatchId, targetBot, orcaSessionId, resource] of [
    ['ask-shared-read-1', 'dsp-shared-read-1', SHARED_BOT_ID, SHARED_SESSION_ID, 'res:one'],
    [
      'ask-other-bot-worker-1',
      'dsp-other-bot-worker-1',
      OTHER_BOT_ID,
      OTHER_BOT_LEASED_WORKER_SESSION_ID,
      'res:other-bot'
    ]
  ] as const) {
    acquireFencedResourceLease(db, {
      askId,
      dispatchId,
      targetBot,
      targetChatId: `orca_session_id:${orcaSessionId}`,
      orcaSessionId,
      boundProcessIncarnation: `inc-${orcaSessionId}`,
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: [resource],
      slaTier: 'routine_ops'
    })
  }

  const dispatcher = new RpcDispatcher({ runtime, methods: [...methods] })
  return {
    tempDir,
    db,
    runtime,
    dispatcher,
    callerTokens: { shared: sharedToken, ownerPrivate: ownerPrivateToken, otherBot: otherBotToken },
    attachmentPaths,
    dispatchStream: async (request, streamOptions) => {
      const frames: RpcResponse[] = []
      await dispatcher.dispatchStreamingObjects(
        request,
        (frame) => void frames.push(frame),
        streamOptions
      )
      return frames
    },
    dispose: () => {
      clearSessionCallerTokenRegistry()
      setAgentSessionAttachmentStore(null)
      setStructuredAgentSessionHost(null)
      vi.restoreAllMocks()
      db.close()
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
}
