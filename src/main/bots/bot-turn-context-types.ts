import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '../../shared/bot-types'
import type { ChatAppSource } from '../../shared/connectors/chat-app-registry'
import type { ContextBundle } from '../../shared/memory/three-domain-memory-types'
import type {
  StructuredAgentSessionTurnContext,
  TurnEndedRows
} from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotHomeFilesystem } from './bot-home'
import type { BotMemoryRecord } from './bot-memory-record'
import type { BotHomeFiles, BotRulesOwner } from './bot-preamble'
import type { BotLaunchedRules } from './bot-turn-rules-update'

export type BotTurnContextFs = Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> &
  Partial<Pick<BotHomeFilesystem, 'listNames' | 'statFile' | 'makeDirectory' | 'fileMissing'>>

export type BotTurnContextRecord = Pick<
  BotMemoryRecord,
  'started' | 'version' | 'changedBesides' | 'removedSince' | 'after' | 'noted' | 'history'
>

export type BotTurnWorkNote = (
  sessionId: string,
  message: AgentJournalMessageItem
) => Promise<string | null>

export type BotTurnChatAppsLookup = (
  botId: string,
  agent: BotAgent
) => readonly ChatAppSource[] | null

export type BotTurnCurrentBotLookup = (botId: string) => BotRulesOwner | null

export type BotTurnContext = StructuredAgentSessionTurnContext & {
  /** The session's agent started; `delivered` when its instructions carried these files, `resumed`
   *  when it carries on its earlier conversation. */
  launched: (
    sessionId: string,
    botId: string,
    folder: string,
    files: BotHomeFiles,
    delivered: boolean,
    rules: BotLaunchedRules,
    resumed: boolean,
    recordedKeys?: AgentSessionBotContextKeys
  ) => void
  /** The launch's linked-skills section; `delivered` when its instructions carried it. */
  linkedSkillsLaunched: (sessionId: string, section: string | null, delivered: boolean) => void
  /** Records the launch-frozen scope/shared memory snapshot for cross-turn delta tails (SRC-29). */
  scopeMemoryLaunched?: (sessionId: string, bundle: ContextBundle, memoryRoot?: string) => void
  /** Queues a `/clear` rotation seed (`[frozen prefix + situation block + last-5-human-turn excerpt]`) for the child's first turn (SRC-21). */
  seedAfterClear?: (sessionId: string, seedText: string) => void
}

export type BotFirstRun = {
  /** Whether this session's next turn is in its bot's first run there, so it carries the rules. */
  active: (botId: string, sessionId: string) => boolean
  /** A turn's reply there is final, even with its workers still running; first run ends when a
   *  real turn completes there (`realTurnCompleted`). Null when its bot isn't in first run there. */
  turnReplied: (
    botId: string,
    sessionId: string,
    turnId: string,
    readItems: (since: number | null) => Promise<TurnEndedRows>
  ) => Promise<void> | null
}

export type Held = string | null | undefined

export const NO_BOT_FIRST_RUN: BotFirstRun = { active: () => false, turnReplied: () => null }
