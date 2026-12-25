import type { RestoredMailRedrive } from './orchestration/mailbox/notifications/restored-mail-redrive'
import { restoredMailNeedsRunningAgent } from './orchestration/mailbox/structured-pointer/restored-mail-admission'
import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import type { BotAgent } from '../../shared/bot-types'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import { basename, resolve } from 'node:path'
import { createChatOrcaSessionIdResolver } from './orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from './orca-runtime'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import { botHomeFolder } from '../bots/bot-home'
import { syncManagedBotPipelineCopies } from '../bots/bot-own-skill-copies'
import {
  resolveEffectivePrimaryBotId,
  watchPrimaryBotChangesForPipelineSync,
  watchProjectKanbanToggleForPipelineSync,
  wrapBotLaunchWithPipelineSync
} from '../pipeline-library/pipeline-bot-sync'
import { isProjectKanbanEnabled } from '../../shared/settings/project-kanban-setting'
import { mergeBotEffectiveSkillRepoIds } from '../bots/bot-project-runtime-env'
import {
  getDefaultPipelineLibraryService,
  registerPipelineLibraryBotSyncHandler
} from '../pipeline-library/pipeline-library-service'
import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'
import type { PipelineDiscoveryContext } from '../pipeline-library/pipeline-scope-filter'
import type { PipelineEntry } from '../../shared/pipeline-library/pipeline-library-types'
import type { botStructuredSessionWiring, WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/bot-chat-reads'
import { noteBotHomePermissionPicked } from '../bots/bot-home-permission-sync'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { isOwnerWorkSession } from '../bots/team-share/work-person'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import { loadedBotGroupHomeFolderIds } from '../bots/bot-group-runtime-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class OrcaRuntimeWithBotSessionHost extends OrcaRuntimeWithBots {
  protected abstract scrubBotToolSecrets(bot: WiredBot, agent?: BotAgent): Promise<void>

  protected abstract readonly restoredMailRedrive: RestoredMailRedrive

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
  private stopPrimaryBotPipelineSync: (() => void) | null = null
  private stopPipelineToggleSync: (() => void) | null = null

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

  /** Resolves the bot/project scope context used to filter active pipelines for a discovery request. */
  resolvePipelineDiscoveryContext(
    workspaceId: string | null | undefined,
    cwd: string | null | undefined,
    agent?: AgentType | null
  ): PipelineDiscoveryContext {
    const bots = this.wiredBots()
    const primaryBotId = resolveEffectivePrimaryBotId(this.store, bots)
    const bot = workspaceId ? this.wiredBotLookup.byHome(workspaceId) : null
    const projectIds = new Set<string>()
    if (bot?.projectId) {
      projectIds.add(bot.projectId)
    }
    const normalizedCwd = cwd?.trim() ? resolve(cwd.trim()) : null
    const comparePath = (value: string): string =>
      process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value)
    const normalizedCwdKey = normalizedCwd ? comparePath(normalizedCwd) : null
    const repos = this.store?.getRepos?.() ?? []
    const matchedRepo = normalizedCwdKey
      ? repos.find((repo) => {
          const repoKey = comparePath(repo.path)
          return (
            normalizedCwdKey === repoKey ||
            normalizedCwdKey.startsWith(`${repoKey}\\`) ||
            normalizedCwdKey.startsWith(`${repoKey}/`)
          )
        })
      : undefined
    if (matchedRepo) {
      projectIds.add(matchedRepo.id)
      if (matchedRepo.displayName.trim()) {
        projectIds.add(matchedRepo.displayName.trim())
      }
      const projects = this.store?.getProjects?.() ?? []
      for (const project of projects) {
        const matchesProject =
          project.members?.some((member) => member.repoId === matchedRepo.id) ||
          project.sourceRepoIds?.includes(matchedRepo.id)
        if (matchesProject) {
          projectIds.add(project.id)
        }
      }
    } else if (normalizedCwd) {
      const folderName = basename(normalizedCwd)
      if (folderName) {
        projectIds.add(folderName)
      }
    }
    const projectId = bot?.projectId ?? [...projectIds][0] ?? null
    return {
      ...(bot ? { botId: bot.id } : {}),
      ...(primaryBotId ? { primaryBotId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(projectIds.size > 0 ? { projectIds: [...projectIds] } : {}),
      ...(agent ? { agent } : {})
    }
  }

  /** Synchronizes managed pipeline copies across all bots registered on this host. */
  async syncAllBotPipelineCopies(activePipelines: readonly PipelineEntry[]): Promise<void> {
    if (!isProjectKanbanEnabled(this.store?.getSettings?.())) {
      return
    }
    const bots = this.wiredBots()
    if (bots.length === 0) {
      return
    }
    const primaryBotId = resolveEffectivePrimaryBotId(this.store, bots)
    await syncManagedBotPipelineCopies({
      activePipelines,
      primaryBotId,
      targets: bots.map((bot) => ({
        botId: bot.id,
        homeDir: botHomeFolder(bot),
        agent: bot.agent,
        projectId: bot.projectId ?? null,
        projectIds: this.store
          ? mergeBotEffectiveSkillRepoIds(bot, this.store)
          : (bot.skillProjects ?? [])
      }))
    })
  }

  /** Re-reads active pipelines and re-syncs all bot copies (e.g. after `ui.primaryBotId` changes). */
  async syncAllActiveBotPipelineCopies(): Promise<void> {
    if (!isProjectKanbanEnabled(this.store?.getSettings?.())) {
      return
    }
    const activePipelines = (await getDefaultPipelineLibraryService().list()).active
    await this.syncAllBotPipelineCopies(activePipelines)
    clearSkillDiscoveryCaches()
  }

  watchPrimaryBotPipelineSync(store: RuntimeStore | null | undefined = this.store): void {
    this.stopPrimaryBotPipelineSync?.()
    this.stopPrimaryBotPipelineSync = watchPrimaryBotChangesForPipelineSync(store, () =>
      this.syncAllActiveBotPipelineCopies()
    )
  }

  watchProjectKanbanTogglePipelineSync(store: RuntimeStore | null | undefined = this.store): void {
    this.stopPipelineToggleSync?.()
    this.stopPipelineToggleSync = watchProjectKanbanToggleForPipelineSync(store, () =>
      this.syncAllActiveBotPipelineCopies()
    )
  }

  disposeBotPipelineSync(): void {
    this.stopPrimaryBotPipelineSync?.()
    this.stopPrimaryBotPipelineSync = null
    this.stopPipelineToggleSync?.()
    this.stopPipelineToggleSync = null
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
    registerPipelineLibraryBotSyncHandler((activeEntries) =>
      this.syncAllBotPipelineCopies(activeEntries)
    )
    const activeStore = store()
    this.watchPrimaryBotPipelineSync(activeStore)
    this.watchProjectKanbanTogglePipelineSync(activeStore)
    const wired = wire({
      store,
      botsAtInstall: this.store?.getBots?.() ?? [],
      bots: this.bots,
      rootOfSession: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
      chats: botChatJournal(),
      work: this.botWork,
      lookAround: this.lookAround,
      requestTurnEnded: (sessionId, turnId, ended) =>
        this.botSessions.turnEnded(sessionId, turnId, ended),
      turnReplied: (sessionId, turnId) => this.botSessions.turnReplied(sessionId, turnId),
      recentChats: (botId, sessionId) => this.botSessions.recentChats(botId, sessionId),
      unansweredQuestionNote: (...args) => this.botSessions.unansweredQuestionNote(...args),
      botChats: (bot, sessionId) => this.botSessions.chatsOf(bot, sessionId),
      pairedBotRosters: this.pairedBotRosters.read,
      clientName: (installationId) => listeningClients(this, installationId)[0]?.name ?? null,
      scrubToolSecrets: (bot, agent) => this.scrubBotToolSecrets(bot, agent)
    })
    return {
      owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
        this.botItems.owedCommentAttachmentUploads(stateDirectory, root),
      ...wired,
      prepareSessionLaunch: wrapBotLaunchWithPipelineSync(
        wired.prepareSessionLaunch,
        (record) => this.wiredBotLookup.byHome(record.location.workspaceId),
        store
      ),
      assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
        this.assertStructuredQueuedMessageAllowed(sessionId, messageId),
      onMessageAdmitted: (message: AdmittedMessage) => this.onChatMessageAdmitted(message),
      onPermissionPicked: (sessionId: string, callerKey: string) =>
        noteBotHomePermissionPicked(this.bots, sessionId, callerKey),
      teammateListsChat: (sessionId: string, workspaceId: string) =>
        this.teammateListsChat(sessionId, workspaceId),
      // The read gate's group membership, so published command availability follows it.
      sessionMembershipCurrent: (sessionId: string) =>
        botGroupSessionMembershipCurrent(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
          this as unknown as OrcaRuntimeService,
          sessionId
        )
    }
  }

  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  abstract isWorkspaceNotificationMuted(workspaceId: string): boolean

  readBotWorkspacePlace(
    workspaceId: string,
    executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): BotWorkspacePlace {
    return readHostBotWorkspacePlace(this.store, workspaceId, executionHostId, () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService.
      loadedBotGroupHomeFolderIds(this as unknown as OrcaRuntimeService)
    )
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
      repliesInSlack: (id: string) => !!this.store && sessionRepliesInSlack(this.store, id)
    }
  }
}
