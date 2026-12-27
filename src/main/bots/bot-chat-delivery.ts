import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionCapabilities } from '../../shared/agent-session/capabilities/agent-session-capabilities'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost,
  type StructuredSessionTurnOutcome
} from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { TookOverNotice } from '../../shared/native-chat/took-over-notice'
import {
  assertBotRunWanted,
  botMessageBody,
  botRunAdmission,
  type BotRunFields
} from './bot-run-message-body'
import {
  primaryInboxPriorityScheduler,
  type PrimaryInboxPriorityScheduler
} from './bot-primary-priority-scheduler'
import { isVerifiedOwnerPrimaryDelivery } from './bot-typed-in-orca'
import type { BotChatHost } from './bot-chat-session'

export { botMessageBody, type BotRunFields } from './bot-run-message-body'

/** A senderless message may still be an automation run, identified on the body. */
export type BotChatSender =
  | AgentMessageSource
  | 'bot-created'
  | 'card-answer'
  | { kind: 'took-over'; tookOver: TookOverNotice }

export type Delivered = {
  sessionId: string
  outcome: StructuredSessionTurnOutcome
  fingerprint: string
}

export type BotDeliverPriorityOptions = {
  scheduler?: PrimaryInboxPriorityScheduler
  capabilities?: Pick<AgentSessionCapabilities, 'steering'> | null
  isTurnRunning?: boolean
  emergencyStop?: boolean
  interruptTurn?: (sessionId: string) => Promise<void>
}

function readHostSessionCapabilities(
  host: Pick<BotChatHost, 'deps'>,
  sessionId: string
): Pick<AgentSessionCapabilities, 'steering'> | null {
  const provider = host.deps.store.getConversation(sessionId)?.provider
  if (!provider) {
    return null
  }
  const agents =
    'agents' in host.deps && host.deps.agents && typeof host.deps.agents === 'object'
      ? host.deps.agents
      : null
  const capsFn = agents && 'capabilities' in agents ? agents.capabilities : undefined
  if (typeof capsFn !== 'function') {
    return null
  }
  const caps = capsFn.call(agents, provider)
  return caps && typeof caps === 'object' && 'steering' in caps ? caps : null
}

function readHostSessionTurnRunning(host: Pick<BotChatHost, 'deps'>, sessionId: string): boolean {
  const publishedWork = Reflect.get(host, 'publishedWork')
  if (typeof publishedWork === 'function') {
    const work: unknown = publishedWork.call(host, sessionId)
    if (work && typeof work === 'object') {
      if (Reflect.get(work, 'working') === true) {
        return true
      }
      const activeTurn = Reflect.get(work, 'activeTurn')
      if (activeTurn !== null && activeTurn !== undefined) {
        return true
      }
      return false
    }
  }
  const conversation = host.deps.store.getConversation(sessionId)
  return Boolean(conversation && Reflect.get(conversation, 'status') === 'working')
}

/** Sends one bot chat turn into `sessionId`, scheduled via PrimaryInboxPriorityScheduler (SRC-20). */
export const deliver = async (
  host: Pick<BotChatHost, 'deps'>,
  /** Sends the turn; the lock is released once it is admitted. */
  turnHost: StructuredAgentTurnHost,
  botId: string,
  sessionId: string,
  text: string,
  from?: BotChatSender,
  run?: BotRunFields,
  priorityOptions?: BotDeliverPriorityOptions
): Promise<Delivered> => {
  const sender =
    from === 'bot-created' || from === 'card-answer'
      ? { origin: from }
      : from?.kind === 'took-over'
        ? { origin: 'took-over' as const, tookOver: from.tookOver }
        : from
          ? { from }
          : {}
  const body = { ...botMessageBody(text, run), ...sender }
  const operationId = run?.messageId ?? mintAgentSessionOperationId(Date.now())
  assertBotRunWanted(run)
  const isOwnerMessage = isVerifiedOwnerPrimaryDelivery({
    from,
    origin: body.origin,
    memorySource: body.memorySource
  })
  const scheduler = priorityOptions?.scheduler ?? primaryInboxPriorityScheduler
  const capabilities =
    priorityOptions?.capabilities !== undefined
      ? priorityOptions.capabilities
      : readHostSessionCapabilities(host, sessionId)

  const isTurnRunning =
    priorityOptions?.isTurnRunning !== undefined
      ? priorityOptions.isTurnRunning
      : readHostSessionTurnRunning(host, sessionId)

  const outcome = await scheduler.enqueue({
    sessionId,
    priority: isOwnerMessage ? 'owner' : 'background',
    capabilities,
    isTurnRunning,
    emergencyStop: priorityOptions?.emergencyStop,
    interruptTurn: priorityOptions?.interruptTurn,
    run: (deliveryMode) =>
      sendAgentTurn({
        kind: 'structured-session',
        host: turnHost,
        sessionId,
        callerKey: `bot-chat:${botId}`,
        turn: {
          body,
          ...(isOwnerMessage ? { personsMessage: true } : {}),
          operationId,
          expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
          delivery: deliveryMode === 'inject' ? 'now' : 'queue',
          // Asked again once a mutation queued ahead of it lets the send run.
          ...(run?.beforeDelivery ? { beforeRun: () => assertBotRunWanted(run) } : {}),
          ...botRunAdmission(run, () => assertBotRunWanted(run), sessionId, operationId, body)
        }
      })
  })
  return { sessionId, outcome, fingerprint: agentSessionSendBodyFingerprint(sessionId, body) }
}
