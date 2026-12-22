// Session target resolution and per-caller authorization for Antigravity in-chat Swarm RPCs.

import { z } from 'zod'
import type { BotShareMethodAccess } from '../../../../../shared/bots/bot-share-rpc-methods'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  AntigravitySwarmReadError,
  SwarmTarget
} from '../../../../../shared/rpc-contract/antigravity-swarm/antigravity-swarm-params'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  locateSwarmInBrainDirs,
  resolveSessionSwarmBrainDirs,
  type LocatedSwarm
} from '../../../../antigravity/antigravity-swarm-locator'
import { isValidSwarmConversationId } from '../../../../antigravity/antigravity-swarm-paths'
import type { SwarmWatcherTargetResolver } from '../../../../antigravity/antigravity-swarm-watcher'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { RpcContext } from '../../core'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'

const SwarmTargetShareEnvelope = lazyZodSchema(() =>
  z.looseObject({
    target: z.looseObject({
      kind: z.string(),
      sessionId: z.string().optional()
    })
  })
)

export const SHARE_BY_SWARM_TARGET: BotShareMethodAccess = {
  kind: 'chat',
  sessionId: (params) => {
    const parsed = SwarmTargetShareEnvelope.safeParse(params).data
    return parsed?.target.kind === 'session' ? parsed.target.sessionId : undefined
  }
}

export type SwarmTargetResolution =
  | { ok: true; located: LocatedSwarm | null }
  | { ok: false; error: AntigravitySwarmReadError }

async function locateSessionSwarm(
  record: NonNullable<
    ReturnType<
      Awaited<ReturnType<typeof requireInstalledStructuredHost>>['deps']['store']['getConversation']
    >
  >,
  sessionId: string,
  dataDirectory: string
): Promise<SwarmTargetResolution> {
  // Reject non-local and WSL sessions until guest brain directory mapping is supported.
  if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID || record.location.wslDistro) {
    return { ok: false, error: 'unsupported_location' }
  }
  if (record.provider !== 'antigravity') {
    return { ok: true, located: null }
  }
  const brainDirs = resolveSessionSwarmBrainDirs({
    sessionId,
    accountHome: record.accountHome,
    dataDirectory
  })
  const seen = new Set<string>()
  for (let i = record.providerHandleChain.length - 1; i >= 0; i -= 1) {
    const nativeId = record.providerHandleChain[i]?.handle.nativeId
    if (!nativeId || seen.has(nativeId) || !isValidSwarmConversationId(nativeId)) {
      continue
    }
    seen.add(nativeId)
    const located = await locateSwarmInBrainDirs(brainDirs, nativeId)
    if (located) {
      return { ok: true, located }
    }
  }
  return { ok: true, located: null }
}

/** Per-caller authorization & location pre-check executed independently for every subscriber/reader. */
export async function authorizeSwarmTarget(
  ctx: RpcContext,
  target: SwarmTarget
): Promise<{ ok: true } | { ok: false; error: AntigravitySwarmReadError }> {
  let host
  try {
    host = await requireInstalledStructuredHost(ctx, target.sessionId, true)
  } catch {
    return { ok: false, error: 'unavailable' }
  }
  const record = host.deps.store.getConversation(target.sessionId)
  if (!record) {
    return { ok: false, error: 'session_not_found' }
  }
  if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID || record.location.wslDistro) {
    return { ok: false, error: 'unsupported_location' }
  }
  return { ok: true }
}

export async function resolveSwarmTarget(
  ctx: RpcContext,
  target: SwarmTarget
): Promise<SwarmTargetResolution> {
  let host
  try {
    host = await requireInstalledStructuredHost(ctx, target.sessionId, true)
  } catch {
    return { ok: false, error: 'unavailable' }
  }
  const record = host.deps.store.getConversation(target.sessionId)
  if (!record) {
    return { ok: false, error: 'session_not_found' }
  }
  return locateSessionSwarm(record, target.sessionId, getProfileUserDataPath())
}

/** Reads directly from the installed host registry so poll ticks never capture a subscriber's RpcContext. */
export function buildSwarmWatcherResolver(target: SwarmTarget): {
  key: string
  resolver: SwarmWatcherTargetResolver
} {
  return {
    key: `session:${target.sessionId}`,
    resolver: async () => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return { ok: false, reason: 'unavailable' }
      }
      const record = host.deps.store.getConversation(target.sessionId)
      if (!record) {
        return { ok: false, reason: 'session_not_found' }
      }
      const res = await locateSessionSwarm(record, target.sessionId, getProfileUserDataPath())
      return res.ok ? { ok: true, located: res.located } : { ok: false, reason: res.error }
    }
  }
}
