import { existsSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { botRequestCardOf } from '../../../../../../shared/bots/bot-request-card'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import type * as BotGroupRuntime from '../../../../../bots/bot-group-runtime'
import {
  escalateUnverifiableSla,
  getWatchdogLease,
  pauseForAuthChallenge
} from '../../../../../bots/execution-surface-provisioner'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  installHarnessRuntimeLifecycle,
  resumeRuntimeAuthChallengeLease
} from '../../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { clearSessionCallerTokenRegistry } from '../../../dispatch/caller-session-token-registry'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import {
  createAdversarialTempEnv,
  seedWorkerBundle
} from './primary-bot-followup-adversarial.test-fixture'
import {
  cards,
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  startBotSession
} from './bot-recipient.test-fixture'
import type * as RecipientRouting from './recipient-routing'

const FRESH_DELEGATED_SESSION = 'f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2'
const NON_EXCL_BOT_HOME = 'f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3'
const NON_EXCL_DELEGATED_S1 = 'f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4'
const NON_EXCL_DELEGATED_S2 = 'f5f5f5f5-f5f5-4f5f-8f5f-f5f5f5f5f5f5'

vi.mock('../../../../../bots/bot-group-runtime', async (original) => {
  const actual = await original<typeof BotGroupRuntime>()
  return {
    ...actual,
    runtimeBotGroups: () => ({
      peerScope: vi.fn(),
      assertPeerScope: () => {},
      noteMailed: () => {},
      store: { memberOf: () => null }
    })
  }
})
vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

function lastCardRefusal(): string | undefined {
  const latest = cards.at(-1)
  if (!latest || typeof latest.body !== 'object' || latest.body === null) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture captures botRequestCardBody payloads.
  return botRequestCardOf(latest.body as AgentJournalItemBody)?.refusal
}

function seedHostSessions(): void {
  const allIds = [
    RANGER_THREAD,
    RANGER_CHAT,
    DOCS_CHAT,
    DOCS_THREAD,
    DOCS_REQUEST,
    FRESH_DELEGATED_SESSION,
    NON_EXCL_BOT_HOME,
    NON_EXCL_DELEGATED_S1,
    NON_EXCL_DELEGATED_S2
  ]
  const records = new Map(allIds.map((id) => [id, botChat('Chat', id).record]))
  const host = {
    hasSession: (id: string) => records.has(id),
    publishBackgroundTasks: () => {},
    publishedWork: () => ({ activeTurn: null }),
    readStatusSummary: () => ({ status: 'idle' }),
    mutations: { supportsTurnInterrupt: () => false },
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()]
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these host methods.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

async function listStagingArtifacts(writableRoot: string): Promise<{
  dirs: string[]
  metaFiles: string[]
}> {
  const stagingRoot = join(writableRoot, '.orca-staging')
  const metaRoot = join(stagingRoot, '.meta')
  const dirs = existsSync(stagingRoot)
    ? (await fsp.readdir(stagingRoot)).filter((entry) => entry !== '.meta')
    : []
  const metaFiles = existsSync(metaRoot) ? await fsp.readdir(metaRoot) : []
  return { dirs, metaFiles }
}

describe('B-R3-03: fail-closed admission blocks follow-ups to Priority-0 fenced sessions (exclusive & non-exclusive)', () => {
  const harness = createOrchestrationRpcHarness()
  const baseSessions = { ranger: [...sessionsOf.ranger!], docs: [...sessionsOf.docs!] }
  const tempDirs: string[] = []
  const disposers: (() => void)[] = []
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    mail.bots[1]!.chatSessionId = DOCS_CHAT
    mail.bots.push(makeTestBot({ id: 'notes', name: 'Notes', chatSessionId: NON_EXCL_BOT_HOME }))
    sessionsOf.ranger = [...baseSessions.ranger]
    sessionsOf.docs = [...baseSessions.docs, FRESH_DELEGATED_SESSION]
    sessionsOf.notes = [NON_EXCL_BOT_HOME, NON_EXCL_DELEGATED_S1, NON_EXCL_DELEGATED_S2]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readRuntimePrimaryBotId reads primaryBotId only.
    const primaryUiState = { primaryBotId: 'ranger' } as ReturnType<typeof mail.runtime.getUIState>
    vi.spyOn(mail.runtime, 'getUIState').mockReturnValue(primaryUiState)
    seedHostSessions()
  })

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      dispose()
    }
    Object.assign(sessionsOf, baseSessions)
    delete sessionsOf.notes
    clearSessionCallerTokenRegistry()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it.each(['expired', 'interrupted', 'paused_auth_challenge', 'escalated'] as const)(
    'blocks follow-up to %s delegated session for BOTH exclusive and non-exclusive workers, rolls back staging, writes refusal card, and allows --chat new recovery for expired/interrupted',
    async (fencedState) => {
      const env = await createAdversarialTempEnv(tempDirs, `orca-br303-${fencedState}-`)
      const pathOptions = { homeDir: env.homeDir, userDataPath: env.userDataPath }
      const exclWritable = join(env.writableRoot, 'excl')
      const plainWritable = join(env.writableRoot, 'plain')
      await Promise.all([
        fsp.mkdir(exclWritable, { recursive: true }),
        fsp.mkdir(plainWritable, { recursive: true })
      ])
      await seedWorkerBundle(mail.db, {
        botId: 'docs',
        ...pathOptions,
        writablePaths: [exclWritable],
        exclusiveResources: ['resource:br303-exclusive']
      })
      await seedWorkerBundle(mail.db, {
        botId: 'notes',
        ...pathOptions,
        writablePaths: [plainWritable],
        exclusiveResources: []
      })
      const lifecycle = installHarnessRuntimeLifecycle(mail.db, {
        mountToolRelay: false,
        userDataPath: env.userDataPath,
        interruptTurn: () => {},
        pathOptions
      })
      disposers.push(lifecycle.dispose)

      const transitionToFenced = async (askId: string): Promise<void> => {
        if (fencedState === 'expired') {
          await lifecycle.watchdog.evaluateSlaDeadline({
            askId,
            probeLiveness: () => 'exited',
            now: 5000
          })
        } else if (fencedState === 'interrupted') {
          for (let i = 0; i < 3; i += 1) {
            await lifecycle.watchdog.recordCommandFailure({
              askId,
              commandKey: 'pnpm test',
              workspaceDiffFingerprint: 'sha256:stuck',
              supportsTurnInterrupt: true,
              now: 5000 + i * 10
            })
          }
        } else if (fencedState === 'paused_auth_challenge') {
          pauseForAuthChallenge(mail.db, askId, 5000)
        } else {
          escalateUnverifiableSla(mail.db, askId, 5000)
        }
      }

      // 1) Exclusive-resource worker bot (Docs) on S1 = DOCS_REQUEST
      startBotSession.mockResolvedValueOnce(DOCS_REQUEST)
      const exclInitial = await mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: 'new',
        type: 'question',
        subject: 'Exclusive task 1',
        body: 'Initial exclusive work'
      })
      await transitionToFenced(exclInitial.message.id)
      expect(getWatchdogLease(mail.db, exclInitial.message.id)?.state).toBe(fencedState)

      const cardsBeforeExcl = cards.length
      await expect(
        mail.send(RANGER_THREAD, {
          to: 'bot:Docs',
          chat: DOCS_REQUEST,
          type: 'question',
          subject: 'Follow-up into fenced exclusive chat',
          body: 'Should be blocked fail-closed'
        })
      ).rejects.toMatchObject({
        code: 'surface_lock_conflict',
        message: expect.stringMatching(/--chat new/i)
      })
      expect(cards.length).toBe(cardsBeforeExcl + 1)
      expect(lastCardRefusal()).toBe('surface_lock_conflict')
      const exclActiveRowsOnS1 = mail.db.db
        .prepare(
          `SELECT ask_id FROM cross_bot_watchdog_leases
           WHERE orca_session_id = ? AND state IN ('active', 'nudged')`
        )
        .all(DOCS_REQUEST)
      expect(exclActiveRowsOnS1).toHaveLength(0)

      const exclStaging = await listStagingArtifacts(exclWritable)
      if (fencedState === 'expired' || fencedState === 'interrupted') {
        expect(exclStaging.dirs).toHaveLength(0)
        expect(exclStaging.metaFiles).toHaveLength(0)
      } else {
        expect(exclStaging.dirs).toEqual([exclInitial.message.id])
        expect(exclStaging.metaFiles.every((f) => f.includes(exclInitial.message.id))).toBe(true)
      }

      if (fencedState === 'expired' || fencedState === 'interrupted') {
        startBotSession.mockResolvedValueOnce(FRESH_DELEGATED_SESSION)
        const recovered = await mail.sent(RANGER_THREAD, {
          to: 'bot:Docs',
          chat: 'new',
          type: 'question',
          subject: 'Fresh session recovery',
          body: 'Take over exclusive resource cleanly'
        })
        expect(getWatchdogLease(mail.db, recovered.message.id)).toMatchObject({
          state: 'active',
          orcaSessionId: FRESH_DELEGATED_SESSION,
          surfaceLockKey: 'resource:br303-exclusive'
        })
      } else if (fencedState === 'paused_auth_challenge') {
        // Human 2FA resume path (resumeRuntimeAuthChallengeLease) remains unaffected.
        const resumed = resumeRuntimeAuthChallengeLease(mail.db, {
          askId: exclInitial.message.id,
          newTurnId: 'turn-2fa-recovered'
        })
        expect(resumed).toMatchObject({
          state: 'active',
          boundTurnId: 'turn-2fa-recovered',
          surfaceLockKey: 'resource:br303-exclusive'
        })
      }

      // 2) Non-exclusive worker bot (Notes, lockKey === null) on S1 = NON_EXCL_DELEGATED_S1
      startBotSession.mockResolvedValueOnce(NON_EXCL_DELEGATED_S1)
      const plainInitial = await mail.sent(RANGER_THREAD, {
        to: 'bot:Notes',
        chat: 'new',
        type: 'question',
        subject: 'Non-exclusive task 1',
        body: 'Initial non-exclusive work'
      })
      await transitionToFenced(plainInitial.message.id)
      expect(getWatchdogLease(mail.db, plainInitial.message.id)?.state).toBe(fencedState)

      const cardsBeforePlain = cards.length
      await expect(
        mail.send(RANGER_THREAD, {
          to: 'bot:Notes',
          chat: NON_EXCL_DELEGATED_S1,
          type: 'question',
          subject: 'Follow-up into fenced non-exclusive chat',
          body: 'Must also fail-closed when lockKey is null'
        })
      ).rejects.toMatchObject({
        code: 'surface_lock_conflict',
        message: expect.stringMatching(/--chat new/i)
      })
      expect(cards.length).toBe(cardsBeforePlain + 1)
      expect(lastCardRefusal()).toBe('surface_lock_conflict')
      const plainActiveRowsOnS1 = mail.db.db
        .prepare(
          `SELECT ask_id FROM cross_bot_watchdog_leases
           WHERE orca_session_id = ? AND state IN ('active', 'nudged')`
        )
        .all(NON_EXCL_DELEGATED_S1)
      expect(plainActiveRowsOnS1).toHaveLength(0)

      const plainStaging = await listStagingArtifacts(plainWritable)
      if (fencedState === 'expired' || fencedState === 'interrupted') {
        expect(plainStaging.dirs).toHaveLength(0)
        expect(plainStaging.metaFiles).toHaveLength(0)
      } else {
        expect(plainStaging.dirs).toEqual([plainInitial.message.id])
        expect(plainStaging.metaFiles.every((f) => f.includes(plainInitial.message.id))).toBe(true)
      }

      if (fencedState === 'expired' || fencedState === 'interrupted') {
        startBotSession.mockResolvedValueOnce(NON_EXCL_DELEGATED_S2)
        const freshPlain = await mail.sent(RANGER_THREAD, {
          to: 'bot:Notes',
          chat: 'new',
          type: 'question',
          subject: 'Fresh non-exclusive recovery',
          body: 'Start fresh non-exclusive chat'
        })
        expect(getWatchdogLease(mail.db, freshPlain.message.id)).toMatchObject({
          state: 'active',
          orcaSessionId: NON_EXCL_DELEGATED_S2,
          surfaceLockKey: null
        })
      }
    }
  )
})
