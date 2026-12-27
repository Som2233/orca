// A host's structured-session wiring for bots: preambles, own tools, the turn context, and look-around turns.
import type { Bot } from '../../shared/bot-types'
import { createBotProviderSwitchWiring } from './bot-provider-switch-sync'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { createBotContextClearedHook } from './bot-home-clear'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import {
  createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated,
  sessionMcpLaunchTools
} from '../mcp-servers/session-mcp-launch'
import { sessionHostMcpDelivered } from '../mcp-servers/session-host-mcp-delivery'
import { createBotTurnContext } from './bot-turn-context'
import { createBotOwnSkillsTurnSync } from './bot-own-skills-turn-sync'
import { botFirstRun } from './bot-first-run'
import { botOwnSkillFolders } from './bot-own-skills'
import { botTurnChatApps, createBotSessionInstructionsResolver } from './bot-session-instructions'
import { createBotSessionMentions } from './bot-session-mentions'
import {
  botLinkedSkillsFolder,
  linkedSkillListing,
  linkedSkillProjects
} from './bot-skill-projects'
import { linkedSkillsSection, NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds,
  resolveBotSessionEnv
} from './bot-project-runtime-env'
import { getBotMcpWorkspaceKey } from './bot-project-session-context'
import {
  createBotStructuredSessionHarness,
  type BotStructuredSessionWiringDeps
} from './bot-structured-session-harness'
import {
  composeBotHarnessSessionInstructions,
  type BotStructuredSessionWiringReturn
} from '../memory/bot-scope-memory-context'
import { getActiveVerifierReadOnlyMode } from '../runtime/orchestration/coordinator/verification/live-blind-verifier-runner'

/** The agents that reload a watched skills folder mid-chat (checked on Claude 2.1.319, Codex 0.163). */
const LIVE_SKILLS_PROVIDERS = new Set(['claude', 'codex'])

/** A bot as the session host's wiring sees it. */
export type WiredBot = Bot

export function botStructuredSessionWiring(
  deps: BotStructuredSessionWiringDeps
): BotStructuredSessionWiringReturn {
  const lookup = createBotLookupIndex(() => deps.store().getBots?.() ?? [])
  const botById = (botId: string) => lookup.byId(botId)
  const botOfRecord = (r: Pick<AgentSessionRecord, 'location'>) =>
    lookup.byHome(r.location.workspaceId)
  const readOnlySession = (id: string): 'look-around' | 'reply-only' | null =>
    getActiveVerifierReadOnlyMode(id) ??
    (deps.lookAround.botOfLook(id) !== null
      ? 'look-around'
      : deps.lookAround.botOfTidyUp(id) !== null
        ? 'reply-only'
        : null)
  const ownSkills = createBotOwnSkillsTurnSync({
    botById,
    botOfRecord,
    isReadOnlySession: (id) => readOnlySession(id) !== null,
    scrubToolSecrets: deps.scrubToolSecrets,
    platform: deps.platform ?? process.platform
  })
  const launchScans = new Map<
    string,
    { ids: readonly string[] | null; disabled?: ReadonlySet<string> }
  >()
  const launchedTools = createSessionLaunchedToolsStore()
  const launchedBotIds = new BoundedMap<string, string>({ maxEntries: 2_000 })
  const harness = createBotStructuredSessionHarness({
    capabilityBundles: deps.capabilityBundles,
    primaryBotId: deps.primaryBotId,
    readUiPrimaryBotId: () => deps.store().getUI?.()?.primaryBotId,
    onSoulBaselineTamper: deps.onSoulBaselineTamper
  })
  const botKey = (id: string) => {
    const bot = botById(launchedBotIds.get(id) ?? '')
    return bot ? getBotMcpWorkspaceKey(bot, deps.store()) : undefined
  }
  const liveSkills = new Set<string>()
  const disabledOf = (bot: Bot | undefined, store = deps.store()) =>
    bot ? getBotProjectDisabledSkills(bot, store) : undefined
  const turnContext = createBotTurnContext(
    localBotHomeFilesystem,
    botFirstRun(botById, (botId) => deps.bots.endFirstRun(botId)),
    deps.chats,
    (sessionId, message) => deps.work.turnNote(sessionId, message),
    deps.bots.memory,
    {
      projects: (botId) => {
        const bot = botById(botId)
        const ids = bot ? mergeBotEffectiveSkillRepoIds(bot, deps.store()) : []
        return ids.length > 0 ? ids : null
      },
      launchScanned: (sessionId) => launchScans.get(sessionId)?.ids ?? null,
      disabledSkills: (id) => disabledOf(botById(id)),
      launchDisabledSkills: (sessionId) => launchScans.get(sessionId)?.disabled,
      listed: async (botId, projects, sessionId) => {
        const store = deps.store()
        const disabled = disabledOf(botById(botId), store)
        if (!liveSkills.has(sessionId)) {
          const linked = await linkedSkillListing(projects, store.getRepos(), disabled)
          return linkedSkillsSection(linked, linked)
        }
        // The running agent rereads the folder, so it is brought up to date before the names go.
        const linked = await linkedSkillProjects(
          { skillProjects: [...projects] },
          store.getRepos(),
          botLinkedSkillsFolder(botId),
          disabled
        )
        return linkedSkillsSection(linked.projects, [], true)
      }
    },
    deps.recentChats,
    deps.unansweredQuestionNote,
    (botId) => botById(botId) ?? null,
    undefined,
    botTurnChatApps(botById, deps.imessageBotId),
    harness.resolveHarness,
    deps.situationBlockProvider
  )
  // The host's bots at install move their saved values out now, not when each next launches.
  deps.botsAtInstall?.forEach((bot) => {
    void deps.scrubToolSecrets?.(bot).catch((error: unknown) => {
      console.warn("[bots] moving a bot's saved tool values failed; its next launch retries", error)
    })
  })
  /** The bot's linked-skills folder brought up to date; rejects when it can't be. */
  const syncLinkedSkills = async (bot: Bot) => {
    const store = deps.store()
    const ids = mergeBotEffectiveSkillRepoIds(bot, store)
    const disabled = getBotProjectDisabledSkills(bot, store)
    const linked = await linkedSkillProjects(
      { ...bot, skillProjects: ids },
      store.getRepos(),
      botLinkedSkillsFolder(bot.id),
      disabled
    )
    return { linked, ids, disabled }
  }
  const mentions = createBotSessionMentions({ botById, ...deps })
  const baseInstructions = createBotSessionInstructionsResolver(
    turnContext,
    deps.imessageBotId,
    harness.resolveHarness
  )
  return {
    resolveSessionInstructions: async (record, launchDirectory, linkedSkills, eachStart) => {
      const bot = ownSkills.noteSession(record)
      await harness.prepareSession(bot, record.sessionId, launchDirectory)
      const base = await baseInstructions(bot, record, launchDirectory, linkedSkills, eachStart)
      return composeBotHarnessSessionInstructions({
        base,
        bot,
        store: deps.store(),
        memoryRoot: deps.memoryRoot,
        cliRegistryUserDataPath: deps.cliRegistryUserDataPath,
        capabilityBundles: deps.capabilityBundles,
        onBundleAssembled: (bundle) =>
          turnContext.scopeMemoryLaunched?.(record.sessionId, bundle, deps.memoryRoot)
      })
    },
    resolveSessionEnv: async (record, launch) => {
      const bot = botOfRecord(record)
      const env = await resolveBotSessionEnv(bot, deps.store(), record.provider, launch)
      const token = harness.mintSessionCallerToken(record.sessionId, bot?.id ?? null)
      return { ...env, [harness.callerTokenEnvKey]: token }
    },
    // The agent turned its roots down after launch: its next turn gets the list.
    reportSessionLinkedSkills: (sessionId, linkedSkills) => {
      // Later links reach it as a list with paths; an empty folder left it nothing to resend.
      liveSkills.delete(sessionId)
      if (linkedSkills !== null) {
        turnContext.linkedSkillsLaunched(sessionId, linkedSkills, false)
      }
    },
    // Every launch of a bot's chat, Look around too: a copy left in its config would be readable by it.
    prepareSessionLaunch: ownSkills.prepareSessionLaunch,
    ...createBotProviderSwitchWiring({
      ...deps,
      botOfRecord,
      onSessionObserved: ownSkills.noteSession,
      getSettings: () => deps.store().getSettings?.() ?? {}
    }),
    onContextCleared: createBotContextClearedHook({ ...deps, botOfRecord }),
    // Every session: a bot's own tools in its home, and the host's MCP servers where they're on.
    resolveSessionToolServers: async (record, launchDirectory, relays, spawnToken) => {
      const bot = botOfRecord(record)
      const harnessBundle = bot ? harness.getActiveBundle(bot.id) : null
      const harnessMcp =
        bot && harnessBundle
          ? {
              enabled: true,
              sessionId: record.sessionId,
              callerToken: harness.ensureSessionCallerToken(record.sessionId, bot.id)
            }
          : undefined
      const { tools, launched } = await sessionMcpLaunchTools(bot, record, launchDirectory, {
        relays,
        ...(spawnToken ? { spawnToken } : {}),
        ...(harnessMcp ? { harnessMcp } : {}),
        isHostMcpEnabled: () => botOfRecord(record)?.hostMcpServers === true,
        ...(bot ? { workspaceKey: getBotMcpWorkspaceKey(bot, deps.store()) } : {})
      })
      launchedTools.set(record.sessionId, launched)
      if (launched && bot) {
        launchedBotIds.set(record.sessionId, bot.id)
      } else {
        launchedBotIds.delete(record.sessionId)
      }
      return tools
    },
    launchTools: {
      changed: async (id) => {
        const l = launchedTools.get(id)
        return l ? sessionLaunchToolsChanged(l, sessionHostMcpDelivered(id), botKey(id)) : false
      },
      outdated: (id) => {
        const l = launchedTools.get(id)
        return l !== undefined && sessionLaunchToolsOutdated(l)
      },
      hostChanges: async (id) => {
        const l = launchedTools.getWithServers(id)
        return l ? sessionHostMcpChanges(l, sessionHostMcpDelivered(id), botKey(id)) : new Map()
      }
    },
    resolveSessionOwnSkills: async (record) => {
      const bot = botOfRecord(record)
      return bot
        ? botOwnSkillFolders(botHomeFolder(bot)).catch((error: unknown) => {
            console.warn("[bots] the bot's own skills could not be read", bot.id, error)
            return []
          })
        : []
    },
    prepareSessionLinkedSkills: async (record) => {
      const bot = botOfRecord(record)
      return bot ? (await syncLinkedSkills(bot)).linked : NO_LINKED_SKILLS
    },
    resolveSessionLinkedSkills: async (record) => {
      const bot = botOfRecord(record)
      if (!bot) {
        return NO_LINKED_SKILLS
      }
      try {
        const { linked, ids, disabled } = await syncLinkedSkills(bot)
        launchScans.set(record.sessionId, { ids: ids.length > 0 ? ids : null, disabled })
        if (LIVE_SKILLS_PROVIDERS.has(record.provider)) {
          liveSkills.add(record.sessionId)
        } else {
          liveSkills.delete(record.sessionId)
        }
        return linked
      } catch (error) {
        // The chat starts without the folder; its turns list the skills instead.
        console.warn('[bots] linked project skills could not be prepared', bot.id, error)
        launchScans.delete(record.sessionId)
        liveSkills.delete(record.sessionId)
        return NO_LINKED_SKILLS
      }
    },
    turnContext: {
      ...turnContext,
      mentions,
      handedOver: (sessionId, message) => {
        deps.work.handedOver(sessionId, message)
        turnContext.handedOver?.(sessionId, message)
      },
      turnEnded: (sessionId, turnId, readItems, writeNote, ended, recordKeys) => {
        deps.work.turnEnded(sessionId)
        deps.requestTurnEnded?.(sessionId, turnId, ended)
        turnContext.turnEnded?.(sessionId, turnId, readItems, writeNote, ended, recordKeys)
        harness.checkSoulAtTurnEnd(sessionId)
      },
      turnReplied: (sessionId, turnId, readItems, placed) => {
        ownSkills.turnReplied(sessionId)
        turnContext.turnReplied?.(sessionId, turnId, readItems)
        deps.turnReplied(sessionId, turnId, placed)
      },
      dispose: () => {
        harness.revokeIssuedCallerTokens()
        ownSkills.dispose()
      }
    },
    readOnlySession,
    quietTurnEnd: (id, outcome, usageLimited) =>
      deps.lookAround.lookTurnIsQuiet(id, outcome, usageLimited === true),
    isBotHome: (workspaceId) => lookup.byHome(workspaceId) !== null
  }
}
