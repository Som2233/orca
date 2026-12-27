// A bot's MEMORY.md as Settings and the bot's own commands change it: every change goes through the
// host's memory record, so it lands in history and no turn end undoes it.
import {
  botMemoryChange,
  botMemoryDate,
  editBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../shared/bot-memory-lines'
import { botMemoryLineFact } from '../../../../shared/bot-memory-line-fact'
import { quickAddBotMemoryChange } from '../../../../shared/bot-memory-quick-add'
import {
  BotChat,
  BotMemoryEdit,
  BotMemoryForget,
  BotMemoryUndo
} from '../../../../shared/rpc-contract/bots-params'
import {
  MemoryNoteParams,
  MemorySearchParams,
  MemoryShowParams,
  MemoryStatusParams
} from '../../../../shared/rpc-contract/memory-params'
import type {
  BotMemoryAuthor,
  BotMemoryHistoryRow,
  BotMemoryHistoryView
} from '../../../../shared/bots/bot-memory-history'
import { botHomeFolder } from '../../../bots/bot-home'
import {
  getThreeDomainMemoryStatus,
  searchThreeDomainMemory,
  showThreeDomainMemory,
  writeThreeDomainMemoryNote
} from '../../../memory/three-domain-memory-service'
import { MEMORY_DREAMER_RPC_METHODS } from './memory-dreamer-methods'
import { errorMessage } from '../../../../shared/errors/error-message'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { resolveSessionCallerToken } from '../dispatch/caller-session-token-registry'
import { namedOrCallerBot } from './bots-caller-bot'
import { readBotChats } from './bots-chats'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

// Requests waiting on one history read share one view: a stalled disk holds no work per request.
const historyViews = new WeakMap<
  Promise<readonly BotMemoryHistoryRow[]>,
  Promise<BotMemoryHistoryView[]>
>()

async function historyView(
  runtime: Parameters<typeof readBotChats>[0],
  bot: Parameters<typeof readBotChats>[1],
  listed: Promise<readonly BotMemoryHistoryRow[]>
): Promise<BotMemoryHistoryView[]> {
  const rows = await listed
  const titles = new Map(
    (await readBotChats(runtime, bot, null, true, 'sessions')).map((chat) => [chat.id, chat.title])
  )
  return rows.map((row) => ({
    ...row,
    chat: 'sessionId' in row.by ? (titles.get(row.by.sessionId) ?? null) : null
  }))
}

/** Who asked for a change that names no chat: the owner in Settings, or an `orca` command. */
function unnamedAuthor({ caller }: Pick<RpcContext, 'caller'>): BotMemoryAuthor {
  return isAgentRpcCaller(caller) ? { kind: 'owner', via: 'cli' } : { kind: 'owner' }
}

export const BOT_MEMORY_METHODS = [
  defineMethod({
    // The one way a fact leaves a bot's MEMORY.md: a turn end puts back any other removal.
    name: 'bots.memory.forget',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMemoryForget,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot, caller } = namedOrCallerBot(params, context)
      return {
        forgot: await context.runtime.bots.memory.forget(
          bot.id,
          botHomeFolder(bot),
          params.fact,
          caller ? { kind: 'bot', sessionId: caller } : unnamedAuthor(context)
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.memory.edit',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMemoryEdit,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      if (params.fact === undefined && params.text.trim() === '') {
        throw new InvalidArgumentError('Missing text')
      }
      // A Quick add the file already states changes nothing and leaves nothing to undo.
      let stated = false
      await context.runtime.bots.memory.change(
        bot.id,
        botHomeFolder(bot),
        unnamedAuthor(context),
        (file) => {
          if (params.fact === undefined) {
            const asked = quickAddBotMemoryChange(file, params.text, botMemoryDate(new Date()))
            stated = asked.stated
            return asked.change
          }
          const facts = parseBotMemoryFacts(file)
          let fact = facts.find((entry) => entry.text === params.fact)
          if (!fact) {
            // Older clients keep a date before U+FF1A in the words, both here and in `params.text`.
            const asked = botMemoryLineFact(params.fact)
            const dated = facts.find(
              (entry) => entry.text === asked.text && entry.date === asked.date
            )
            fact = dated && { ...dated, date: null }
          }
          if (!fact) {
            throw new InvalidArgumentError(
              'That memory changed meanwhile. Open it again to edit it.'
            )
          }
          return botMemoryChange(file, editBotMemoryFact(file, fact, params.text))
        }
      )
      return params.fact === undefined ? { alreadyInMemory: stated } : {}
    }
  }),
  defineMethod({
    name: 'bots.memory.history',
    permission: 'workspace',
    share: 'not-shared',
    params: BotChat,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      const listed = runtime.bots.memory.history(bot.id)
      let view = historyViews.get(listed)
      if (!view) {
        view = historyView(runtime, bot, listed)
        historyViews.set(listed, view)
      }
      return { rows: await view }
    }
  }),
  defineMethod({
    name: 'bots.memory.undo',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMemoryUndo,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      return {
        undone: await context.runtime.bots.memory.undo(bot.id, botHomeFolder(bot), params.id)
      }
    }
  })
]

function wrapMemoryDomainError(error: unknown): never {
  if (error instanceof InvalidArgumentError) {
    throw error
  }
  throw new InvalidArgumentError(errorMessage(error))
}

export async function executeMemoryNoteRpc(
  params: Parameters<typeof writeThreeDomainMemoryNote>[0],
  context: Pick<RpcContext, 'caller' | 'orchestrationCaller' | 'sessionCallerToken'> & {
    runtime: Pick<RpcContext['runtime'], 'getOrchestrationDb'>
  },
  options?: { memoryRoot?: string }
) {
  const authenticatedSession = sessionCallerOf(context.orchestrationCaller)
  const tokenBinding = resolveSessionCallerToken(context.sessionCallerToken)
  const authenticatedSessionId =
    authenticatedSession?.orcaSessionId ??
    authenticatedSession?.sessionId ??
    tokenBinding?.orcaSessionId ??
    null
  const agentCaller = isAgentRpcCaller(context.caller)
  const requestedCallerSessionId = params.callerSessionId?.trim() || null
  if (
    agentCaller &&
    requestedCallerSessionId !== null &&
    requestedCallerSessionId !== authenticatedSession?.orcaSessionId &&
    requestedCallerSessionId !== authenticatedSession?.sessionId &&
    requestedCallerSessionId !== tokenBinding?.orcaSessionId
  ) {
    throw new InvalidArgumentError('Agent callers cannot supply an unverified callerSessionId.')
  }
  const callerSessionId = agentCaller
    ? authenticatedSessionId
    : (authenticatedSessionId ?? requestedCallerSessionId)
  try {
    return await writeThreeDomainMemoryNote(
      {
        ...params,
        dispatchId: params.dispatchId ?? tokenBinding?.dispatchId ?? undefined,
        askId: params.askId ?? tokenBinding?.askId ?? undefined
      },
      {
        db: context.runtime.getOrchestrationDb(),
        callerSessionId,
        ignoreParamCallerSessionId: agentCaller,
        memoryRoot: options?.memoryRoot
      }
    )
  } catch (error) {
    wrapMemoryDomainError(error)
  }
}

export const MEMORY_DOMAIN_RPC_METHODS = [
  defineMethod({
    name: 'memory.show',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryShowParams,
    handler: async (params) => {
      try {
        return await showThreeDomainMemory(params)
      } catch (error) {
        wrapMemoryDomainError(error)
      }
    }
  }),
  defineMethod({
    name: 'memory.search',
    permission: 'workspace',
    share: 'not-shared',
    params: MemorySearchParams,
    handler: async (params) => {
      try {
        return await searchThreeDomainMemory(params)
      } catch (error) {
        wrapMemoryDomainError(error)
      }
    }
  }),
  defineMethod({
    name: 'memory.note',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryNoteParams,
    handler: async (params, context) => executeMemoryNoteRpc(params, context)
  }),
  defineMethod({
    name: 'memory.status',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryStatusParams,
    handler: async (params) => {
      try {
        return await getThreeDomainMemoryStatus(params)
      } catch (error) {
        wrapMemoryDomainError(error)
      }
    }
  }),
  ...MEMORY_DREAMER_RPC_METHODS
] as const
