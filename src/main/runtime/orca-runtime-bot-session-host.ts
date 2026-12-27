import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { SessionEnvLaunch } from './agent-session/launch/structured-session-env-resolver'
import type { RestoredMailRedrive } from './orchestration/mailbox/notifications/restored-mail-redrive'
import { restoredMailNeedsRunningAgent } from './orchestration/mailbox/structured-pointer/restored-mail-admission'
import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import type { BotAgent } from '../../shared/bot-types'
import { createChatOrcaSessionIdResolver } from './orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from './orca-runtime'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import { mergeBotEffectiveSkillRepoIds } from '../bots/bot-project-runtime-env'
import type { botStructuredSessionWiring, WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/bot-chat-reads'
import { noteBotPermissionPicked } from '../bots/bot-home-permission-sync'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { isOwnerWorkSession } from '../bots/team-share/work-person'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import {
  loadedBotGroupHomeFolderIds,
  loadedBotGroupMemberBotId
} from '../bots/bot-group-runtime-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'
import { botHomeFolder } from '../bots/bot-home'
import {
  BotCapabilityBundleStore,
  registerRuntimeCapabilityBundleStore
} from '../bot-capabilities/bot-capability-bundle-store'
import { tryStampExternalOriginMessageTaint } from '../bots/external-taint-lease-stamp'
import {
  buildControlPlaneSituationBlock,
  ContextWaterlineGuard
} from '../bots/bot-context-waterline-guard'
import { PrimaryContextWaterlineScheduler } from '../bots/bot-context-waterline-scheduler'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  mapAgentProviderToVerifierKind,
  registerLiveBlindVerifierDispatcher
} from './orchestration/coordinator/verification/reply-verification-inputs'
import {
  createRuntimeLiveBlindVerifierRunner,
  findConfiguredVerifierBot
} from './orchestration/coordinator/verification/live-blind-verifier-runner'
import {
  installHarnessRuntimeLifecycle,
  resumeRuntimeAuthChallengeLease
} from './orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { getLatestCallerTokenBindingForSession } from './rpc/dispatch/caller-session-token-registry'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class OrcaRuntimeWithBotSessionHost extends OrcaRuntimeWithBots {
  private harnessLifecycleDispose: (() => void) | null = null
  private primaryContextWaterlineScheduler: PrimaryContextWaterlineScheduler | null = null

  protected abstract scrubBotToolSecrets(bot: WiredBot, agent?: BotAgent): Promise<void>

  private runtimeService(): OrcaRuntimeService {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
    return this as unknown as OrcaRuntimeService
  }

  protected disposeHarnessRuntimeLifecycle(): void {
    this.primaryContextWaterlineScheduler?.dispose()
    this.primaryContextWaterlineScheduler = null
    this.harnessLifecycleDispose?.()
    this.harnessLifecycleDispose = null
    registerLiveBlindVerifierDispatcher(null, null)
  }

  protected abstract readonly restoredMailRedrive: RestoredMailRedrive
  protected abstract orchestrationDbPath(): string

  redriveVerifiedGroupMail(sessionId: string, handles: ReadonlySet<string>): void {
    const restored: string[] = []
    const delivery = this.orchestrationStructuredMailboxPointerDelivery
    for (const handle of handles) {
      // An active pass owns its admission slot until all its queued reruns settle.
      if (restoredMailNeedsRunningAgent(handle) && !delivery.handingOver(handle)) {
        restored.push(handle)
      } else if (this.resolveStructuredMailboxTarget(handle)?.sessionId === sessionId) {
        void delivery.deliverRestoredForHandle(handle)
      }
    }
    if (restored.length) {
      this.restoredMailRedrive.start(restored)
    }
  }

  /** A bot session's gate on a queued message; the runtime overrides it. */
  protected assertStructuredQueuedMessageAllowed(_sessionId: string, _messageId: string): void {}

  private readonly wiredBotLookup = createBotLookupIndex(() => this.wiredBots())
  protected readonly primaryContextWaterlineGuard = new ContextWaterlineGuard()

  /** The linked-project skills folder every chat of the bot homed at this workspace loads. */
  botLinkedSkillsFolderOfHome(workspaceId: string | null | undefined): string | null {
    const bot = this.wiredBotLookup.byHome(workspaceId)
    if (!bot) {
      return null
    }
    const effective = this.store
      ? mergeBotEffectiveSkillRepoIds(bot, this.store)
      : (bot.skillProjects ?? [])
    // Unlinking every project hides its skills at once, before the folder's links are removed.
    return effective.length > 0 ? botLinkedSkillsFolder(bot.id) : null
  }

  /** The bots on this host's store, read per call. */
  protected wiredBots(): readonly WiredBot[] {
    return this.store?.getBots?.() ?? []
  }

  /** The structured host's bot side: their sessions' tools and memory, Look around, and the queued-message gate.
   *  The lazily loaded host bootstrap passes `wire`, keeping the bot wiring off the boot bundle. */
  protected botStructuredSessionHostDeps(
    store: () => RuntimeStore,
    wire: typeof botStructuredSessionWiring
  ) {
    const orchestrationDb = this.getOrchestrationDb()
    const capabilityBundles = new BotCapabilityBundleStore(orchestrationDb)
    registerRuntimeCapabilityBundleStore(capabilityBundles)
    this.disposeHarnessRuntimeLifecycle()
    const lifecycle = installHarnessRuntimeLifecycle(orchestrationDb)
    this.harnessLifecycleDispose = lifecycle.dispose
    const listVerifierBots = () => this.wiredBots()
    registerLiveBlindVerifierDispatcher(
      createRuntimeLiveBlindVerifierRunner(this.runtimeService(), listVerifierBots),
      () => mapAgentProviderToVerifierKind(findConfiguredVerifierBot(listVerifierBots())?.agent)
    )
    const botsAtInstall = this.store?.getBots?.() ?? []
    for (const bot of botsAtInstall) {
      void capabilityBundles
        .migrateBotHomeCapabilitiesToSql({ botId: bot.id, botHome: botHomeFolder(bot) })
        .catch((error: unknown) => {
          console.warn('[bots] migrating bot capabilities to SQLite failed', bot.id, error)
        })
    }
    const botDeps = wire({
      store,
      botsAtInstall,
      bots: this.bots,
      rootOfSession: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
      chats: botChatJournal(),
      work: this.botWork,
      lookAround: this.lookAround,
      requestTurnEnded: (sessionId, turnId, ended) =>
        this.botSessions.turnEnded(sessionId, turnId, ended),
      turnReplied: (sessionId, turnId, placed) =>
        this.botSessions.turnReplied(sessionId, turnId, placed),
      recentChats: (botId, sessionId) => this.botSessions.recentChats(botId, sessionId),
      unansweredQuestionNote: (...args) => this.botSessions.unansweredQuestionNote(...args),
      botChats: (bot, sessionId) => this.botSessions.chatsOf(bot, sessionId),
      pairedBotRosters: this.pairedBotRosters.read,
      clientName: (installationId) => listeningClients(this, installationId)[0]?.name ?? null,
      scrubToolSecrets: (bot, agent) => this.scrubBotToolSecrets(bot, agent),
      imessageBotId: () => this.imessageHost?.connectedBotId() ?? null,
      capabilityBundles,
      primaryBotId: () => store().getUI?.()?.primaryBotId ?? null,
      situationBlockProvider: () => buildControlPlaneSituationBlock(orchestrationDb)
    })
    this.primaryContextWaterlineScheduler = new PrimaryContextWaterlineScheduler({
      guard: this.primaryContextWaterlineGuard,
      getDb: () => this.getOrchestrationDb(),
      isPrimarySession: (sessionId) => {
        const primaryId = store().getUI?.()?.primaryBotId
        if (!primaryId) {
          return false
        }
        const workspaceId =
          getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.location.workspaceId
        return Boolean(workspaceId && this.wiredBotLookup.byHome(workspaceId)?.id === primaryId)
      },
      resolveCanonicalSessionId: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
      onRotated: (seedText, childSessionId) => {
        botDeps.turnContext.seedAfterClear?.(childSessionId, seedText)
        botDeps.turnContext.compacted?.(childSessionId)
      }
    })
    return {
      owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
        this.botItems.owedCommentAttachmentUploads(stateDirectory, root),
      ...botDeps,
      turnContext: {
        ...botDeps.turnContext,
        turnReplied: (sessionId, turnId, readItems, placed) => {
          this.primaryContextWaterlineScheduler?.recordTurnAssistantOutput(
            sessionId,
            turnId,
            readItems
          )
          botDeps.turnContext.turnReplied?.(sessionId, turnId, readItems, placed)
        },
        turnEnded: (sessionId, turnId, readItems, writeNote, ended, recordKeys) => {
          this.primaryContextWaterlineScheduler?.recordTurnAssistantOutput(
            sessionId,
            turnId,
            readItems
          )
          botDeps.turnContext.turnEnded?.(
            sessionId,
            turnId,
            readItems,
            writeNote,
            ended,
            recordKeys
          )
        },
        dispose: () => {
          this.disposeHarnessRuntimeLifecycle()
          botDeps.turnContext.dispose?.()
        }
      },
      resolveSessionEnv: async (record: AgentSessionRecord, launch?: SessionEnvLaunch) => {
        if (
          botDeps.isBotHome(record.location.workspaceId) ||
          botDeps.readOnlySession(record.sessionId)
        ) {
          return botDeps.resolveSessionEnv(record, launch)
        }
        const { resolveChatProjectEnv } =
          await import('./agent-session/environment/chat-project-env')
        return resolveChatProjectEnv(record, store(), this.botGroupHomeIds, {
          read: () => this.getExistingOrchestrationDbForReceipts(),
          path: () => this.orchestrationDbPath()
        })
      },
      assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
        this.assertStructuredQueuedMessageAllowed(sessionId, messageId),
      restartContinued: () => this.structuredAgentSessionLaunchContinuation.done,
      onMessageAdmitted: (message: AdmittedMessage) => {
        tryStampExternalOriginMessageTaint(
          () => this.getOrchestrationDb(),
          message,
          this.wiredBotLookup.byHome(message.workspaceId)?.id ?? null
        )
        try {
          const db = this.getOrchestrationDb()
          const paused = db.db
            .prepare(
              `SELECT l.ask_id FROM cross_bot_watchdog_leases l
               JOIN security_approval_requests a ON a.target_ref_id = l.ask_id
               WHERE l.orca_session_id = ? AND l.state = 'paused_auth_challenge' AND a.status = 'approved'
               ORDER BY a.decided_at DESC LIMIT 1`
            )
            .get(message.sessionId)
          if (paused && typeof paused.ask_id === 'string' && !message.joinsRunningTurn) {
            const binding = getLatestCallerTokenBindingForSession(message.sessionId)
            resumeRuntimeAuthChallengeLease(db, {
              askId: paused.ask_id,
              newTurnId: message.clientMessageId,
              newProcessIncarnation: binding?.processIncarnation ?? null
            })
          }
        } catch {
          // Non-fatal resume check when DB is uninitialized.
        }
        if (message.body.kind === 'message') {
          const text = message.body.blocks
            .map((block) => (block.type === 'text' ? block.text : ''))
            .join('\n')
          if (message.body.from) {
            this.primaryContextWaterlineGuard.recordLateReplyWakeup(message.sessionId)
            this.primaryContextWaterlineScheduler?.cancelTimer(message.sessionId)
          } else if (text.trim()) {
            this.primaryContextWaterlineGuard.recordHumanInput(message.sessionId, text)
            this.primaryContextWaterlineScheduler?.scheduleIdleCheck(message.sessionId)
          }
        }
        this.onChatMessageAdmitted(message)
      },
      onPermissionPicked: (sessionId: string, callerKey: string) =>
        noteBotPermissionPicked(this.bots, sessionId, callerKey, (id) =>
          loadedBotGroupMemberBotId(this.runtimeService(), id)
        ),
      teammateListsChat: (sessionId: string, workspaceId: string) =>
        this.teammateListsChat(sessionId, workspaceId),
      // The read gate's group membership, so published command availability follows it.
      sessionMembershipCurrent: (sessionId: string) =>
        botGroupSessionMembershipCurrent(this.runtimeService(), sessionId)
    }
  }

  abstract readonly structuredAgentSessionLaunchContinuation: { done: Promise<unknown> }

  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  abstract isWorkspaceNotificationMuted(workspaceId: string): boolean

  private readonly botGroupHomeIds = () => loadedBotGroupHomeFolderIds(this.runtimeService())

  readBotWorkspacePlace(
    workspaceId: string,
    executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): BotWorkspacePlace {
    return readHostBotWorkspacePlace(this.store, workspaceId, executionHostId, this.botGroupHomeIds)
  }

  /** A chat's phone attention: muted by its workspace's filters or its bot's switches, with its group room. */
  protected botAttentionDeliveryDeps() {
    const isWorkspaceMuted = (id: string) => this.isWorkspaceNotificationMuted(id)
    type Muted = Parameters<typeof isStructuredAttentionMuted>
    return {
      isMuted: (scope: Muted[1], news: Muted[2]) =>
        isStructuredAttentionMuted(
          { isWorkspaceMuted, bots: () => this.wiredBotLookup.byHomeList(scope.workspaceId) },
          scope,
          news
        ),
      readBotWorkspacePlace: (scope: Muted[1]) =>
        this.readBotWorkspacePlace(scope.workspaceId, scope.executionHostId),
      readBotGroupRoom: (sessionId: string) => this.botSessions.groupRoomOf(sessionId),
      isBotHome: (workspaceId: string) =>
        this.wiredBotLookup.byHome(physicalWorkspaceOf(workspaceId)) !== null,
      isOwnerSession: (sessionId: string) => isOwnerWorkSession(this, sessionId),
      repliesInSlack: (id: string) => !!this.store && sessionRepliesInSlack(this.store, id),
      reconcileQuestion: (scope: Muted[1], sessionId: string, questionId: string | null) =>
        this.mobileNotifications.reconcileStructuredQuestionAttention(scope, sessionId, questionId)
    }
  }
}
