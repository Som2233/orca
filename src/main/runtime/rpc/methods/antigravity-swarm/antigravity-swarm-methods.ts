// Minimal execution-host async RPC handlers for Antigravity in-chat Swarm read & subscription.

import { SHARE_SELF } from '../../../../../shared/bots/bot-share-rpc-methods'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  AntigravitySwarmReadParams,
  AntigravitySwarmSubscribeParams,
  AntigravitySwarmUnsubscribeParams,
  type AntigravitySwarmReadResult
} from '../../../../../shared/rpc-contract/antigravity-swarm/antigravity-swarm-params'
import {
  antigravitySwarmStore,
  SWARM_DEFAULT_REPLY_BUDGET_BYTES
} from '../../../../antigravity/antigravity-swarm-store'
import { antigravitySwarmWatcher } from '../../../../antigravity/antigravity-swarm-watcher'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { supportsStructuredSessions } from '../structured-sessions/creation/structured-agent-session-gate'
import {
  authorizeSwarmTarget,
  buildSwarmWatcherResolver,
  resolveSwarmTarget,
  SHARE_BY_SWARM_TARGET
} from './antigravity-swarm-target-resolution'

function replyBudgetFor(ctx: RpcContext): number {
  return ctx.clientKind && ctx.requestId
    ? remoteRpcContentBudget(ctx.requestId)
    : SWARM_DEFAULT_REPLY_BUDGET_BYTES
}

/** Ties a swarm stream to transport abort and request-id unsubscribe (`antigravitySwarm.unsubscribe`). */
function bindSwarmStream(
  ctx: RpcContext,
  subscriptionId: string,
  onClose: () => void
): { isClosed: () => boolean; close: () => void } {
  let closed = false
  let releaseStream = (): void => {}
  const onAbort = (): void => releaseStream()
  const cleanup = (): void => {
    closed = true
    ctx.signal?.removeEventListener('abort', onAbort)
    onClose()
  }
  const registration =
    typeof ctx.runtime.registerOwnedSubscriptionCleanup === 'function'
      ? ctx.runtime.registerOwnedSubscriptionCleanup(
          subscriptionId,
          cleanup,
          ctx.connectionId,
          ctx.requestId
        )
      : (() => {
          ctx.runtime.registerSubscriptionCleanup(
            subscriptionId,
            cleanup,
            ctx.connectionId,
            ctx.requestId
          )
          return { releaseIfCurrent: () => ctx.runtime.cleanupSubscription(subscriptionId) }
        })()
  releaseStream = registration.releaseIfCurrent
  ctx.signal?.addEventListener('abort', onAbort, { once: true })
  if (ctx.signal?.aborted) {
    onAbort()
  }
  return { isClosed: () => closed, close: () => releaseStream() }
}

let swarmSubSeq = 0

export const ANTIGRAVITY_SWARM_METHODS = [
  defineMethod({
    name: 'antigravitySwarm.read',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmReadParams,
    handler: async (params, ctx): Promise<AntigravitySwarmReadResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: true, status: 'none' }
      }
      return antigravitySwarmStore.readSwarm(resolved.located, {
        etag: params.etag,
        maxReplyBytes: replyBudgetFor(ctx)
      })
    }
  }),
  defineStreamingMethod({
    name: 'antigravitySwarm.subscribe',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmSubscribeParams,
    handler: async (params, ctx, emit) => {
      if (!supportsStructuredSessions(ctx)) {
        emit({ type: 'error', reason: 'unavailable' })
        return
      }
      // Always authorize every subscriber independently before joining any shared watch channel.
      const auth = await authorizeSwarmTarget(ctx, params.target)
      if (!auth.ok) {
        emit({ type: 'error', reason: auth.error })
        return
      }
      const seq = ++swarmSubSeq
      const subscriptionId = `antigravity-swarm:${ctx.connectionId ?? 'local'}:${seq}`
      let dispose = (): void => {}
      const stream = bindSwarmStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      const { key, resolver } = buildSwarmWatcherResolver(params.target)
      dispose = antigravitySwarmWatcher.subscribe(key, resolver, {
        maxEventBytes: replyBudgetFor(ctx),
        emit,
        onOversize: () => {
          try {
            emit({ type: 'end' })
          } catch {
            // ignore emit failures during oversize teardown
          }
          stream.close()
        }
      })
      if (stream.isClosed()) {
        dispose()
      }
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.unsubscribe',
    permission: 'workspace',
    share: SHARE_SELF,
    params: AntigravitySwarmUnsubscribeParams,
    handler: async ({ subscriptionId }, ctx) => {
      ctx.runtime.releaseSubscriptionByRequest(ctx.connectionId, subscriptionId)
      return { unsubscribed: true }
    }
  })
] as const
