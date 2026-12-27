import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Bot, BotAgent } from '../../shared/bot-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { NewChatPermissionSettings } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import type { BotProviderSwitchSyncOptions } from './bot-provider-switch-sync'
import type { KnownPairedBotRoster } from './hosts/paired-bot-rosters'
import type { botEffectiveLaunchOptions } from './bot-start-options'
import type { BotLookAroundStore } from './bot-look-around-store'
import type { BotTurnNoteRead } from './bot-idle-items-note'
import type { TurnEndedVerdict } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotChatJournal } from './bot-turn-rows'
import type { BotTurnNotes } from './bot-turn-notes'
import type { BotController } from './bot-controller'
import type { BotWorkRecord } from './bot-work-record'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import {
  getRuntimeActiveCapabilityBundle,
  verifySoulBaselineIntegrity,
  type BotCapabilityBundleStore
} from '../bot-capabilities/bot-capability-bundle-store'
import { appendBotAuthorizedCliInstructions } from '../cli-tools/bot-cli-allowlist-store'
import {
  getLatestCallerTokenForSessionLaunch,
  issueSessionCallerToken,
  ORCA_SESSION_CALLER_TOKEN_ENV,
  revokeCallerTokensForSession
} from '../runtime/rpc/dispatch/caller-session-token-registry'
import { botHomeFolder } from './bot-home'
import { resolveBotPreambleHarnessOptions } from './bot-preamble-harness-trim'

export type BotStructuredSessionWiringDeps = BotProviderSwitchSyncOptions & {
  store: () => {
    getBots?: () => readonly Bot[]
    getRepos: () => readonly Repo[]
    getUI?: () => { primaryBotId?: string | null }
    getSettings?: () => Parameters<typeof botEffectiveLaunchOptions>[0] & NewChatPermissionSettings
  } & BotProjectRuntimeEnvStore
  bots: Pick<BotController, 'endFirstRun' | 'memory' | 'setHome' | 'homeCleared'>
  chats: BotChatJournal
  work: Pick<BotWorkRecord, 'turnNote' | 'handedOver' | 'turnEnded'>
  lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp' | 'lookTurnIsQuiet'>
  requestTurnEnded?: (sessionId: string, turnId: string, ended?: TurnEndedVerdict) => void
  turnReplied: (sessionId: string, turnId: string, placed?: Promise<void>) => void
  botsAtInstall?: readonly Bot[]
  recentChats?: BotTurnNotes['recentChats']
  unansweredQuestionNote?: BotTurnNoteRead
  botChats?: (bot: Bot, sessionId: string) => Promise<readonly BotChatRow[]>
  pairedBotRosters?: (servers: ReadonlySet<string>) => Promise<readonly KnownPairedBotRoster[]>
  clientName?: (installationId: string) => string | null
  scrubToolSecrets?: (bot: Bot, agent?: BotAgent) => Promise<void>
  imessageBotId?: () => string | null
  /** Optional override for the three-domain memory root (defaults to ~/.orca/memory). */
  memoryRoot?: string
  /** Optional userDataPath override for CLI registry lookups in isolated tests. */
  cliRegistryUserDataPath?: string
  /** Authoritative <= 1,200 tok SQLite situation block provider re-injected after compaction (SRC-21). */
  situationBlockProvider?: (sessionId: string) => string | null
} & Omit<BotStructuredSessionHarnessDeps, 'readUiPrimaryBotId'>

export type SoulBaselineTamperEvent = {
  botId: string
  sessionId: string
  soulFilePath: string
  expectedSignature: string
  actualSignature: string | null
}

export type BotStructuredSessionHarnessDeps = {
  capabilityBundles?: Pick<
    BotCapabilityBundleStore,
    'getActiveBundle' | 'getBundleRecord' | 'migrateBotHomeCapabilitiesToSql'
  >
  primaryBotId?: () => string | null
  readUiPrimaryBotId: () => string | null | undefined
  onSoulBaselineTamper?: (event: SoulBaselineTamperEvent) => void
}

/** Coordinates SQLite capability bundle migration, harness preamble options, and SOUL.md baseline checks. */
export function createBotStructuredSessionHarness(deps: BotStructuredSessionHarnessDeps) {
  const soulBaselines = new BoundedMap<
    string,
    { botId: string; soulFilePath: string; expectedSignature: string }
  >({ maxEntries: 2_000 })
  const issuedTokenSessions = new Set<string>()

  const mintSessionCallerToken = (sessionId: string, botId: string | null): string => {
    const { token } = issueSessionCallerToken({
      orcaSessionId: sessionId,
      processIncarnation: randomUUID(),
      botId
    })
    issuedTokenSessions.add(sessionId)
    return token
  }

  const ensureSessionCallerToken = (sessionId: string, botId: string | null): string =>
    getLatestCallerTokenForSessionLaunch(sessionId) ?? mintSessionCallerToken(sessionId, botId)

  const revokeIssuedCallerTokens = (): void => {
    for (const sessionId of issuedTokenSessions) {
      revokeCallerTokensForSession(sessionId)
    }
    issuedTokenSessions.clear()
  }

  const getActiveBundle = (botId: string) =>
    deps.capabilityBundles?.getActiveBundle(botId) ?? getRuntimeActiveCapabilityBundle(botId)

  const resolveHarness = (botId: string) =>
    resolveBotPreambleHarnessOptions({
      botId,
      primaryBotId: deps.primaryBotId ? deps.primaryBotId() : deps.readUiPrimaryBotId(),
      activeBundle: getActiveBundle(botId)
    })

  const prepareSession = async (
    bot: Bot | null,
    sessionId: string,
    launchDirectory: string
  ): Promise<void> => {
    const botHome = bot ? botHomeFolder(bot) : null
    if (
      bot &&
      botHome &&
      deps.capabilityBundles &&
      deps.capabilityBundles.getBundleRecord(bot.id) === null
    ) {
      await deps.capabilityBundles
        .migrateBotHomeCapabilitiesToSql({ botId: bot.id, botHome })
        .catch((error: unknown) => {
          console.warn('[bots] migrating bot capabilities to SQLite failed', bot.id, error)
        })
    }
    if (!bot) {
      return
    }
    const soulFilePath = join(launchDirectory, 'SOUL.md')
    const soulRaw = await readFile(soulFilePath, 'utf8').catch(() => null)
    if (soulRaw !== null) {
      soulBaselines.set(sessionId, {
        botId: bot.id,
        soulFilePath,
        expectedSignature: getDiskBaselineSignature(soulRaw)
      })
    } else {
      soulBaselines.delete(sessionId)
    }
  }

  const appendAuthorizedClis = (base: string | null, bot: Bot | null): Promise<string | null> => {
    const botHome = bot ? botHomeFolder(bot) : null
    const bundleRecord =
      bot && deps.capabilityBundles ? deps.capabilityBundles.getBundleRecord(bot.id) : undefined
    return appendBotAuthorizedCliInstructions(
      base,
      botHome,
      undefined,
      bot
        ? {
            botId: bot.id,
            ...(bundleRecord !== undefined ? { bundleRecord } : {})
          }
        : undefined
    )
  }

  const checkSoulAtTurnEnd = (sessionId: string): void => {
    const baseline = soulBaselines.get(sessionId)
    if (!baseline) {
      return
    }
    void verifySoulBaselineIntegrity(baseline.soulFilePath, baseline.expectedSignature)
      .then((verification) => {
        if (!verification.intact) {
          console.warn('[bots] SOUL.md baseline integrity check failed at turn end', {
            botId: baseline.botId,
            sessionId
          })
          deps.onSoulBaselineTamper?.({
            botId: baseline.botId,
            sessionId,
            soulFilePath: baseline.soulFilePath,
            expectedSignature: baseline.expectedSignature,
            actualSignature: verification.actualSignature
          })
        }
      })
      .catch((error: unknown) => {
        console.warn('[bots] SOUL.md baseline integrity check errored', baseline.botId, error)
      })
  }

  return {
    resolveHarness,
    getActiveBundle,
    prepareSession,
    appendAuthorizedClis,
    checkSoulAtTurnEnd,
    mintSessionCallerToken,
    ensureSessionCallerToken,
    revokeIssuedCallerTokens,
    callerTokenEnvKey: ORCA_SESSION_CALLER_TOKEN_ENV
  }
}
