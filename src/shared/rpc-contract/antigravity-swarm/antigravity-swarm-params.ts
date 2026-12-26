// Minimal Zod-validated RPC parameter contracts for Antigravity in-chat Swarm inspection.

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from '../structured-agent-session/structured-agent-session-identifiers'

export const SwarmTargetParams = lazyZodSchema(() =>
  z.strictObject({
    kind: z.literal('session'),
    sessionId: SessionId
  })
)

export const AntigravitySwarmReadParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams,
    etag: z.string().min(1).max(128).optional()
  })
)

export const AntigravitySwarmSubscribeParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams
  })
)

export const AntigravitySwarmUnsubscribeParams = lazyZodSchema(() =>
  z.strictObject({
    subscriptionId: z.string().min(1).max(256)
  })
)

export type AntigravitySwarmReadInput = z.infer<typeof AntigravitySwarmReadParams>
export type AntigravitySwarmSubscribeInput = z.infer<typeof AntigravitySwarmSubscribeParams>
export type AntigravitySwarmUnsubscribeInput = z.infer<typeof AntigravitySwarmUnsubscribeParams>

export type {
  AntigravitySwarmReadError,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent,
  SwarmTarget
} from '../../antigravity-swarm/antigravity-swarm-types'
