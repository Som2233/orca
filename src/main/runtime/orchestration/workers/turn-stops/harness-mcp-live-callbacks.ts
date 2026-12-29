// Live runtime callbacks for built-in loopback `orca-harness-mcp` (SRC-14/B-02).
import { BotCapabilityBundleStore } from '../../../../bot-capabilities/bot-capability-bundle-store'
import { releaseCrossBotDispatchLeaseOnSettlement } from '../../../../bots/cross-bot-dispatch-surface-lifecycle'
import { getWatchdogLease } from '../../../../bots/execution-surface-provisioner'
import { cancelSameSessionWatchdogTimers } from '../../../../bots/execution-surface-session-fencing'
import type {
  HarnessMcpToolContext,
  OrcaHarnessMcpDeps
} from '../../../../bots/tool-relay/orca-harness-mcp'
import {
  getThreeDomainMemoryStatus,
  searchThreeDomainMemory,
  showThreeDomainMemory
} from '../../../../memory/three-domain-memory-service'
import { replySubject } from '../../../../../shared/orchestration/mailbox/reply-subject'
import { runLiveReplyVerificationPipeline } from '../../coordinator/verification/reply-verification-lifecycle'
import { recordOrchestrationHandBack } from '../../db/messages/helper-mailbox-hand-back'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { releaseLeaseAfterVerifiedReply } from '../../../rpc/methods/orchestration/messaging/reply-lease-release'
import {
  freezeLeaseForAuthChallenge,
  observeBrowserResponseForHarness
} from './auth-challenge-guard'
import type { CrossBotAskWatchdog } from './cross-bot-ask-watchdog'
import { cancelRuntimeWatchdogLease } from './harness-rpc-activity-registry'

export type HarnessMcpLiveCallbackOptions = {
  db: OrchestrationDb
  watchdog: CrossBotAskWatchdog
  userDataPath?: string
  memoryRoot?: string
  notifyMessageArrived?: (to: string, type: string) => void
  runBrowserTool?: (
    toolName: string,
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ) => Promise<unknown>
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function asHandbackReason(value: unknown): 'auth_challenge' | 'misrouted' | 'out_of_scope' {
  switch (value) {
    case 'auth_challenge':
    case 'misrouted':
    case 'out_of_scope':
      return value
    default:
      throw new OrchestrationError(
        'invalid_argument',
        'Invalid handback reason. Expected auth_challenge, misrouted, or out_of_scope.'
      )
  }
}

/** Wires real live orchestration, three-domain memory, and per-bot browser handlers into `orca-harness-mcp`. */
export function buildLiveHarnessMcpCallbacks(
  options: HarnessMcpLiveCallbackOptions
): Pick<
  OrcaHarnessMcpDeps,
  | 'onOrchestrationReply'
  | 'onOrchestrationHandback'
  | 'onOrchestrationStatus'
  | 'onMemoryShow'
  | 'onMemorySearch'
  | 'onMemoryStatus'
  | 'onBrowserTool'
> {
  const { db, watchdog, userDataPath, memoryRoot } = options

  return {
    onOrchestrationReply: async (args, ctx) => {
      const askId = asNonEmptyString(args.id) ?? ctx.askId
      const replyBody = typeof args.body === 'string' ? args.body : null
      if (!askId || replyBody === null) {
        throw new OrchestrationError(
          'invalid_argument',
          'orca_orchestration_reply requires both id and body.'
        )
      }
      const original = db.getMessageById(askId)
      if (!original) {
        throw new OrchestrationError('not_found', `Original message "${askId}" was not found.`)
      }
      const verified = await runLiveReplyVerificationPipeline({
        db,
        askId,
        replyBody,
        userDataPath,
        memoryRoot
      })
      const stored = db.commitWorkerDoneMessageMutation(() => {
        const message = db.insertMessage({
          from: ctx.orcaSessionId ? `orca_session_id:${ctx.orcaSessionId}` : original.to_handle,
          senderDispatchId: ctx.dispatchId ?? undefined,
          to: original.from_handle,
          subject: replySubject(original.subject),
          body: verified.body,
          threadId: original.thread_id ?? original.id,
          replyTo: original.id,
          runId: original.run_id
        })
        db.markAsRead([original.id], { kind: 'reply' })
        return message
      })
      const released = await releaseLeaseAfterVerifiedReply({
        db,
        askId,
        verdict: verified.verdict,
        watchdog,
        skipStagingCommit: false
      })
      options.notifyMessageArrived?.(stored.to_handle, stored.type)
      return {
        ok: true,
        messageId: stored.id,
        askId,
        verificationRan: verified.verificationRan,
        verdict: verified.verdict,
        leaseReleased: released.released
      }
    },

    onOrchestrationHandback: async (args, ctx) => {
      const askId = asNonEmptyString(args.id) ?? ctx.askId
      if (!askId) {
        throw new OrchestrationError('invalid_argument', 'orca_orchestration_handback requires id.')
      }
      const reason = asHandbackReason(args.reason)
      const note = typeof args.note === 'string' ? args.note : ''
      const result = recordOrchestrationHandBack(db, {
        askId,
        reason,
        note,
        from: ctx.orcaSessionId ? `orca_session_id:${ctx.orcaSessionId}` : undefined
      })
      if (reason === 'auth_challenge' && result.leasePaused) {
        const pausedLease = getWatchdogLease(db, askId)
        if (pausedLease) {
          cancelSameSessionWatchdogTimers(db, pausedLease, (id) => watchdog.cancelSlaTimer(id))
        } else {
          watchdog.cancelSlaTimer(askId)
          cancelRuntimeWatchdogLease(db, askId)
        }
        await freezeLeaseForAuthChallenge(db, {
          askId,
          reason: 'auth_challenge',
          channel: 'external_cli',
          detail: note,
          originSessionId: ctx.orcaSessionId,
          memoryRoot
        })
      } else if (reason === 'misrouted' || reason === 'out_of_scope') {
        watchdog.cancelSlaTimer(askId)
        await releaseCrossBotDispatchLeaseOnSettlement(db, askId, {
          pathOptions: userDataPath ? { userDataPath } : undefined
        })
      }
      if (result.coordinatorHandle) {
        options.notifyMessageArrived?.(result.coordinatorHandle, 'escalation')
      }
      return result
    },

    onOrchestrationStatus: async (args, ctx) => {
      const askId = asNonEmptyString(args.askId) ?? asNonEmptyString(args.id) ?? ctx.askId
      const taskId = asNonEmptyString(args.taskId)
      const note = asNonEmptyString(args.note)
      if (askId || ctx.orcaSessionId) {
        watchdog.recordHostActivity(
          { askId: askId ?? null, orcaSessionId: ctx.orcaSessionId },
          'rpc_call'
        )
      }
      const lease = askId ? getWatchdogLease(db, askId) : null
      const task = taskId ? db.getTask(taskId) : null
      return {
        ok: true,
        botId: ctx.botId,
        note,
        lease: lease
          ? {
              askId: lease.askId,
              dispatchId: lease.dispatchId,
              state: lease.state,
              leaseEpoch: lease.leaseEpoch,
              surfaceLockKey: lease.surfaceLockKey,
              taintedExternal: lease.taintedExternal
            }
          : null,
        task: task
          ? {
              id: task.id,
              status: task.status,
              mandateTier: task.mandate_tier,
              verificationStatus: task.verification_status
            }
          : null
      }
    },

    onMemoryShow: async (args) => {
      const scope = asNonEmptyString(args.scope) ?? 'shared'
      const path = asNonEmptyString(args.path) ?? undefined
      return showThreeDomainMemory({ scope, ...(path ? { path } : {}) }, { memoryRoot })
    },

    onMemorySearch: async (args) => {
      const query = asNonEmptyString(args.query)
      if (!query) {
        throw new OrchestrationError('invalid_argument', 'orca_memory_search requires query.')
      }
      const scope = asNonEmptyString(args.scope) ?? 'shared'
      const maxMatches =
        typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : 10
      return searchThreeDomainMemory({ scope, query, maxMatches }, { memoryRoot })
    },

    onMemoryStatus: async (args) => {
      const scope = asNonEmptyString(args.scope) ?? undefined
      return getThreeDomainMemoryStatus(scope ? { scope } : {}, { memoryRoot })
    },

    onBrowserTool: async (toolName, args, ctx) => {
      const bundle = new BotCapabilityBundleStore(db, { userDataPath }).getActiveBundle(ctx.botId)
      if (!bundle || (bundle.mountsAndLocks.orcaBrowserProfiles?.length ?? 0) === 0) {
        throw new OrchestrationError(
          'mandate_denied',
          `Optional browser tool "${toolName}" is not authorized for bot "${ctx.botId}".`
        )
      }
      if (!options.runBrowserTool) {
        throw new OrchestrationError(
          'browser_runtime_unavailable',
          `Browser runtime bridge is not attached for tool "${toolName}".`
        )
      }
      const result = await options.runBrowserTool(toolName, args, ctx)
      await observeBrowserResponseForHarness(db, ctx.orcaSessionId, result)
      return result
    }
  }
}
