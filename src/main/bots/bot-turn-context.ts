// A running bot chat hears of outside memory changes and receipts its own committed writes.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { type BotMemoryTopics, readBotMemoryTopics } from './bot-turn-memory-update'
import { createScopeMemoryTurnTracker } from '../memory/scope-memory-turn-delta'
import { createSituationReinjectTracker } from './bot-context-situation-block'
import { botListKey, botTurnListsUpdate, unknownBotLists } from './bot-turn-lists'
import { carriedBotTurn, createBotTurnStore, unrunBotTurn } from './bot-turn-carried'
import type { BotTurnNotes } from './bot-turn-notes'
import { type BotTurnNoteRead, withNoteGiven } from './bot-idle-items-note'
import {
  type BotTurnLinkedSkills,
  launchedLinkedSkills,
  linkedProjectsKey,
  linkedSkillsUpdate as skillsUpdate,
  NO_BOT_TURN_LINKED_SKILLS,
  relinkedSkills
} from './bot-turn-linked-skills'
import {
  NO_BOT_FIRST_RUN,
  type BotFirstRun,
  type BotTurnChatAppsLookup,
  type BotTurnContext,
  type BotTurnContextFs,
  type BotTurnContextRecord,
  type BotTurnCurrentBotLookup,
  type BotTurnWorkNote,
  type Held
} from './bot-turn-context-types'
import type { StructuredAgentSessionTurnContextPlan as TurnPlan } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import {
  botLaunchedInstructions,
  resolvedBotTurnRules,
  withBotRulesUpdate
} from './bot-turn-rules-update'
import {
  type BotTurnGiven as Given,
  botTurnHomeUpdate,
  readBotTurnHomeFiles,
  clearedBotTurnFiles,
  createBotTurnEndWait,
  launchedBotTurnGiven,
  mergeBotTurnContextKeys,
  rewoundBotTurnFiles
} from './bot-turn-given'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { endBotTurnMemory } from './bot-turn-end-memory'
import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotPreambleHarnessOptions } from './bot-preamble'
import { botTurnFirstRunRules, carriesBotFirstRunRules } from './bot-turn-first-run'
import { createBotMemoryRecord } from './bot-memory-record'

export { BOT_MEMORY_UPDATED_NOTE } from '../../shared/bots/bot-memory-updated-note'

export type { BotTurnContext, BotFirstRun } from './bot-turn-context-types'

export function createBotTurnContext(
  fs: BotTurnContextFs,
  /** A new bot's first run in a session: its rules ride each turn there, until the owner's turn ends. */
  firstRun: BotFirstRun = NO_BOT_FIRST_RUN,
  /** Any conversation's rows, so a turn end hears of outside turns still running beside it. */
  chats = NO_BOT_CHAT_JOURNAL,
  /** Which worker a turn's conversation handed its code work to. */
  workNote: BotTurnWorkNote = async () => null,
  /** Each bot's MEMORY.md as Orca last recorded it, which Forget also updates. */
  record: BotTurnContextRecord = createBotMemoryRecord(fs),
  linkedSkills: BotTurnLinkedSkills = NO_BOT_TURN_LINKED_SKILLS,
  /** The chats and live work visible to this turn. */
  recentChats: BotTurnNotes['recentChats'] = async () => null,
  /** Idle work for this chat and, outside automation runs, its owner-question reminders. */
  turnNote: BotTurnNoteRead = async () => null,
  currentBot: BotTurnCurrentBotLookup = () => null,
  turnEndWaitMs?: number,
  /** Current connected chat apps, so connection changes refresh an already-running chat on its next turn. */
  currentBotChatApps?: BotTurnChatAppsLookup,
  /** Current harness trimming options (`isPrimary`, `cliMode`), refreshed on each turn. */
  currentBotHarness?: (botId: string) => BotPreambleHarnessOptions | undefined,
  /** Authoritative <= 1,200 tok SQLite situation block provider re-injected after compaction (SRC-21). */
  situationBlockProvider?: (sessionId: string) => string | null
): BotTurnContext {
  const readTopics = (folder: string): Promise<BotMemoryTopics> => readBotMemoryTopics(fs, folder)
  // Per session, in memory: after a host restart, `launched` says what the relaunched agent read.
  const given = new Map<string, Given>()
  const scopeMemory = createScopeMemoryTurnTracker()
  const situationReinject = createSituationReinjectTracker(situationBlockProvider)
  const compactions = new Map<string, number>()
  /** What a chat compacted before its first launch here held, so its resend isn't called an edit. */
  const heldAtRest = new Map<string, AgentSessionBotContextKeys>()
  const compactionGeneration = (sessionId: string) => compactions.get(sessionId) ?? 0
  const turnEnd = createBotTurnEndWait(given, turnEndWaitMs)
  const firstRunEnd = createBotTurnEndWait(given, turnEndWaitMs)
  const storedAfterTurn = async (sessionId: string) => {
    await Promise.all([turnEnd.stored(sessionId), firstRunEnd.stored(sessionId)])
    return given.get(sessionId)
  }
  const { update, carry, markTurnActive } = createBotTurnStore(given)
  /** A project linked or unlinked since launch makes the list the agent should have now. */
  const relinked = async (sessionId: string, entry: Given): Promise<Given> => {
    const next = await relinkedSkills(linkedSkills, sessionId, entry)
    if (next) {
      update(sessionId, next)
    }
    return given.get(sessionId) ?? entry
  }
  /** Orca's Tools and Rules, under the bot's current name and connected chat apps, go first. */
  const withOrcaRules = (
    sessionId: string,
    entry: Given,
    held: Held,
    plan: TurnPlan | null,
    id?: string
  ) =>
    withBotRulesUpdate(
      resolvedBotTurnRules(
        entry.orcaRules,
        entry.botId,
        currentBot(entry.botId),
        currentBotChatApps,
        currentBotHarness
      ),
      held,
      plan,
      (orcaRules, sent) => {
        update(sessionId, { orcaRules })
        if (sent) {
          carry(sessionId, id, { orcaRules: true })
        }
      }
    )
  /** `personTurn`: the turn opens with a person's words, which the chat's lists and work ride with. */
  const planTurn = async (
    sessionId: string,
    message: AgentJournalMessageItem,
    held: Held,
    id: string | undefined,
    personTurn: boolean
  ): Promise<TurnPlan | null> => {
    const stored = await storedAfterTurn(sessionId)
    if (!stored) {
      return null
    }
    const gen = compactionGeneration(sessionId)
    update(sessionId, rewoundBotTurnFiles(stored, held))
    const recorded = given.get(sessionId) ?? stored
    const receiptVersion = record.version(stored.botId)
    const noteId = personTurn ? id : undefined
    const [entry, files, topics, work, recent, unanswered, scopeDelta] = await Promise.all([
      relinked(sessionId, stored),
      readBotTurnHomeFiles(fs, stored.folder),
      readTopics(stored.folder),
      personTurn ? workNote(sessionId, message).catch(() => null) : null,
      personTurn ? recentChats(stored.botId, sessionId).catch(() => null) : null,
      turnNote(sessionId, stored.botId, message, noteId, recorded).catch(() => null),
      scopeMemory.planDelta(sessionId)
    ])
    const home = botTurnHomeUpdate(entry, files, topics, receiptVersion, personTurn)
    update(sessionId, home.atStart)
    const skillsNow = skillsUpdate(entry)
    const rules = carriesBotFirstRunRules(message)
      ? await botTurnFirstRunRules(fs, firstRun, sessionId, entry, files.soul ?? null)
      : null
    const lists = recent && botTurnListsUpdate(entry.lists, recent, id)
    const listKeys = lists ? { recentChats: botListKey(lists.next) } : undefined
    const keys = mergeBotTurnContextKeys(home.contextKeys, unanswered, listKeys)
    const isCurrent = () => {
      const current = given.get(sessionId)
      return (
        compactionGeneration(sessionId) === gen &&
        current?.launchedHomeKeys === stored.launchedHomeKeys &&
        current.lists === entry.lists
      )
    }
    const situationBlock = situationReinject.plan(sessionId)
    const said = [
      rules,
      ...home.updates,
      skillsNow?.text,
      lists?.text,
      work,
      unanswered?.text,
      scopeDelta?.deltaText,
      situationBlock
    ].filter(Boolean)
    if (said.length === 0 && !unanswered) {
      return withOrcaRules(sessionId, entry, held, null, id)
    }
    const plan: TurnPlan = {
      text: said.join('\n\n'),
      ...(home.note ? { note: home.note } : {}),
      ...(keys.botContextKeys ? { botContextKeys: keys.botContextKeys } : {}),
      uncertain: () => {
        if (!lists || !isCurrent()) {
          return undefined
        }
        update(sessionId, { lists: lists.uncertain })
        return { recentChats: botListKey(lists.uncertain) }
      },
      given: withNoteGiven(unanswered, () => {
        // Even when stale: the receipt is written either way, and must be taken back with the send.
        carry(
          sessionId,
          id,
          carriedBotTurn(home, skillsNow, rules, unanswered, scopeDelta?.changed)
        )
        const current = isCurrent()
        situationReinject.commit(sessionId, situationBlock, id, current)
        if (!current) {
          return
        }
        scopeMemory.commitDelta(sessionId, scopeDelta, id)
        update(sessionId, {
          ...home.given(),
          ...(rules ? { firstRunRulesGiven: true } : {}),
          ...(lists ? { lists: lists.next } : {}),
          ...(skillsNow ? { skills: skillsNow.skills } : {}),
          ...keys.noteKeys
        })
      })
    }
    return withOrcaRules(sessionId, entry, held, plan, id)
  }
  return {
    launched: (sessionId, botId, folder, files, delivered, orcaRules, resumed, recordedKeys) => {
      if (!resumed) {
        turnEnd.clear(sessionId)
        firstRunEnd.clear(sessionId)
      }
      record.started(botId, files.memory)
      given.set(
        sessionId,
        launchedBotTurnGiven({
          botId,
          folder,
          files,
          delivered,
          memoryRecord: record.version(botId),
          skillProjects: linkedProjectsKey(
            linkedSkills.launchScanned(sessionId),
            linkedSkills.launchDisabledSkills?.(sessionId)
          ),
          orcaRules,
          prior: given.get(sessionId),
          resumed,
          // Compacted since: keys still on the record are ones whose clear failed to save.
          recordedKeys: heldAtRest.has(sessionId) ? undefined : recordedKeys,
          heldKeys: heldAtRest.get(sessionId)
        })
      )
      heldAtRest.delete(sessionId)
      // A resumed conversation keeps the memory/ it saw, so its first turn tells what changed since.
      // Otherwise what memory/ held at launch is what the agent can have read; a turn before this lands
      // takes it.
      if (!given.get(sessionId)?.topics) {
        void readTopics(folder).then((topics) => {
          if (given.get(sessionId)?.topics === null) {
            update(sessionId, { topics })
          }
        })
      }
    },
    linkedSkillsLaunched: (sessionId, section, delivered) =>
      update(sessionId, launchedLinkedSkills(section, delivered)),
    scopeMemoryLaunched: scopeMemory.recordLaunch,
    seedAfterClear: situationReinject.seedAfterClear,
    // A worker's report or an attachment starts turns too; outside changes to the bot's files and the
    // skills replacement must not wait for a person's words.
    launchedInstructions: (sessionId) => {
      const entry = given.get(sessionId)
      return entry
        ? { ...botLaunchedInstructions(entry.orcaRules), botContextKeys: entry.launchedHomeKeys }
        : null
    },
    providerDisconnected: (sessionId) => update(sessionId, { lists: unknownBotLists() }),
    compacted: (sessionId, held) => {
      compactions.set(sessionId, (compactions.get(sessionId) ?? 0) + 1)
      scopeMemory.reanchorAfterCompaction(sessionId)
      situationReinject.markCompacted(sessionId)
      const entry = given.get(sessionId)
      if (entry) {
        update(sessionId, clearedBotTurnFiles(entry))
      } else if (held) {
        heldAtRest.set(sessionId, held)
      }
    },
    compactionGeneration,
    unrun: (sessionId, id) => {
      const rolledBack =
        scopeMemory.rollbackDelta(sessionId, id) || situationReinject.rollback(sessionId, id)
      const entry = given.get(sessionId)
      const withdrawn = entry && unrunBotTurn(entry, id)
      if (!withdrawn) {
        return rolledBack ? { keys: {} } : undefined
      }
      entry.carried.find((turn) => turn.id === id)?.unsayNote?.()
      update(sessionId, withdrawn.fields)
      return withdrawn.context
    },
    launchUpdate: (sessionId, message, held, id) => planTurn(sessionId, message, held, id, false),
    plan: (sessionId, message, held, id) => planTurn(sessionId, message, held, id, true),
    handedOver: (sessionId) =>
      markTurnActive(sessionId, { memoryAtStart: null, topicsAtStart: null, receiptAtStart: null }),
    turnRunning: (sessionId) => markTurnActive(sessionId),
    turnReplied: (sessionId, turnId, readItems) => {
      const entry = given.get(sessionId)
      const done = entry?.firstRunRulesGiven
        ? firstRun.turnReplied(entry.botId, sessionId, turnId, readItems)
        : null
      if (done) {
        firstRunEnd.track(sessionId, done)
      }
    },
    turnEnded: (sessionId, turnId, readItems, writeNote, _ended, recordBotContextKeys) => {
      const done = endBotTurnMemory(
        { fs, chats, record, given, update, readTopics, compactionGeneration },
        sessionId,
        turnId,
        readItems,
        writeNote,
        recordBotContextKeys
      )
      if (done) {
        turnEnd.track(sessionId, done)
      }
    }
  }
}
