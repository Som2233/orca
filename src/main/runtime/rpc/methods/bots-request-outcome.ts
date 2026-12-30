// How a bot request named by a card in the chat that sent it has ended, and its answer, from Orca's record.
import { BotRequestOutcomeParams } from '../../../../shared/rpc-contract/bots-look-around-params'
import type { BotRequestCardReading } from '../../../../shared/bots/bot-request-card'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { readPayloadDeliverableArtifacts } from '../../../../shared/native-chat/artifacts/deliverable-artifact-manifest'
import type { DeliverableArtifactMetadata } from '../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { defineMethod, InvalidArgumentError } from '../core'
import { isBotAnswerTo } from './orchestration/messaging/bot-request-outcome'
import { readClientAskOutcome } from './orchestration/messaging/client-ask-card'

export const BOT_REQUEST_OUTCOME_METHOD = defineMethod({
  name: 'bots.request.outcome',
  permission: 'workspace',
  share: 'not-shared',
  params: BotRequestOutcomeParams,
  handler: ({ messageId, onClient }, context): BotRequestCardReading => {
    // People's paired windows and phones read it as they read that chat; an agent over a device's pairing does not.
    if (context.caller?.kind === 'paired-device' && context.caller.agent) {
      throw new InvalidArgumentError('Bot requests are read in Orca.')
    }
    const db = context.runtime.getOrchestrationDb()
    // Any window showing the asking chat reads it: what it says is that chat's own mail.
    if (onClient) {
      return readClientAskOutcome(db, messageId)
    }
    const botRequest = db.getBotRequest(messageId)
    if (!botRequest) {
      return { outcome: null, answer: null, mailIds: [], chatId: null }
    }
    const outcome = db.getBotRequestOutcome(messageId)
    const request = db.getMessageById(messageId)
    // Retiring a Run or resetting messages deletes the mail but keeps the request and its outcome.
    if (!request) {
      return { outcome, answer: null, mailIds: [], chatId: null }
    }
    const replies = db.getThreadMessagesFor(request.thread_id ?? request.id, request.from_handle)
    // The newest answer: an acceptance first, then the result, which the card shows once it lands.
    const answerReplies = replies.filter((reply) => isBotAnswerTo(reply.payload, messageId))
    const answer = answerReplies.at(-1)
    const artifactsByFile = new Map<string, DeliverableArtifactMetadata>()
    for (const reply of answerReplies) {
      for (const artifact of readPayloadDeliverableArtifacts(reply.payload)) {
        artifactsByFile.set(artifact.file, artifact)
      }
    }
    const artifacts = [...artifactsByFile.values()]
    let verificationStatus: BotRequestCardReading['verificationStatus'] = null
    let needsVerification = false
    let dispatchId: string | null = null
    try {
      const leaseMeta = db.db
        .prepare(
          `SELECT l.dispatch_id, l.state, t.verification_status
           FROM cross_bot_watchdog_leases l
           LEFT JOIN dispatch_contexts d ON d.id = l.dispatch_id
           LEFT JOIN tasks t ON t.id = d.task_id
           WHERE l.ask_id = ?
           LIMIT 1`
        )
        .get(messageId)
      if (leaseMeta) {
        dispatchId = typeof leaseMeta.dispatch_id === 'string' ? leaseMeta.dispatch_id : null
        needsVerification = leaseMeta.state === 'paused_auth_challenge'
        const rawVer = leaseMeta.verification_status
        if (
          rawVer === 'unverified' ||
          rawVer === 'step1_passed' ||
          rawVer === 'verified' ||
          rawVer === 'rejected'
        ) {
          verificationStatus = rawVer
        }
      }
    } catch {
      // Older schema without cross_bot_watchdog_leases or verification_status degrades cleanly.
    }
    const answerBody = answer?.body ?? null
    const payloadTruncated =
      typeof answerBody === 'string' && answerBody.includes('[Orca payload firewall truncated')
    return {
      outcome,
      answer: answerBody,
      // Only a bot's chat (from_bot_id set, see botRequestSender) folds the reply mail into the card; a
      // project chat keeps it as the rows its agent was woken by, so a late answer lands at the bottom.
      mailIds: botRequest.from_bot_id ? replies.map((reply) => reply.id) : [],
      // A request is mailed to the chat it runs in: the bot's Chat, a named one, or one made for it.
      chatId: parseOrcaSessionAddress(request.to_handle),
      delivered: true,
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(verificationStatus ? { verificationStatus } : {}),
      ...(payloadTruncated ? { payloadTruncated: true } : {}),
      ...(needsVerification ? { needsVerification: true } : {}),
      ...(dispatchId ? { dispatchId } : {})
    }
  }
})
