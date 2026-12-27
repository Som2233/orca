import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  DeliverableArtifactExtension,
  DeliverableArtifactMimeKind
} from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import {
  AGENT_SESSION_DELIVERABLE_ARTIFACT_READ_ERRORS,
  type AgentSessionDeliverableArtifactReadError,
  type AgentSessionReadDeliverableArtifactResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-deliverable-artifact-params'

export type DeliverableArtifactIdentity = {
  target: RuntimeClientTarget
  sessionId: string
  file: string
}

export type DeliverableArtifactDocument = {
  file: string
  name: string
  resolvedPath: string
  sizeBytes: number
  extension: DeliverableArtifactExtension
  mimeKind: DeliverableArtifactMimeKind
  previewable: boolean
  truncated: boolean
  previewText?: string
}

export type DeliverableArtifactReadOutcome =
  | { ok: true; artifact: DeliverableArtifactDocument }
  | { ok: false; reason: AgentSessionDeliverableArtifactReadError | 'unavailable' }

const READ_TIMEOUT_MS = 15_000
const MAX_CACHED_ENTRIES = 64

const cache = new Map<string, DeliverableArtifactDocument>()

function cacheKey(identity: DeliverableArtifactIdentity): string {
  const runtime =
    identity.target.kind === 'local' ? 'local' : `environment:${identity.target.environmentId}`
  return JSON.stringify([runtime, identity.sessionId, identity.file])
}

function remember(key: string, doc: DeliverableArtifactDocument): void {
  cache.delete(key)
  cache.set(key, doc)
  if (cache.size > MAX_CACHED_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) {
      cache.delete(oldestKey)
    }
  }
}

function isKnownError(value: unknown): value is AgentSessionDeliverableArtifactReadError {
  return AGENT_SESSION_DELIVERABLE_ARTIFACT_READ_ERRORS.some((known) => known === value)
}

export function peekCachedDeliverableArtifact(
  identity: DeliverableArtifactIdentity
): DeliverableArtifactDocument | null {
  return cache.get(cacheKey(identity)) ?? null
}

export function clearDeliverableArtifactCache(): void {
  cache.clear()
}

export function isRetryableDeliverableArtifactFailure(
  reason: AgentSessionDeliverableArtifactReadError | 'unavailable'
): boolean {
  return reason === 'unavailable' || reason === 'not_found'
}

export async function readDeliverableArtifact(
  identity: DeliverableArtifactIdentity,
  options: { includePreview?: boolean; fresh?: boolean; signal?: AbortSignal } = {}
): Promise<DeliverableArtifactReadOutcome> {
  const includePreview = options.includePreview === true
  const key = cacheKey(identity)
  const cached = cache.get(key)
  if (
    !options.fresh &&
    cached &&
    (!includePreview || !cached.previewable || cached.previewText !== undefined)
  ) {
    return { ok: true, artifact: cached }
  }
  try {
    const result = await callRuntimeRpc<AgentSessionReadDeliverableArtifactResult>(
      identity.target,
      'agentSession.readDeliverableArtifact',
      {
        sessionId: identity.sessionId,
        file: identity.file,
        includePreview
      },
      { timeoutMs: READ_TIMEOUT_MS, ...(options.signal ? { signal: options.signal } : {}) }
    )
    if (!result || typeof result !== 'object') {
      return { ok: false, reason: 'unavailable' }
    }
    if (!result.ok) {
      cache.delete(key)
      return { ok: false, reason: isKnownError(result.error) ? result.error : 'unavailable' }
    }
    const preservedPreview =
      !includePreview &&
      result.previewText === undefined &&
      cached &&
      cached.previewText !== undefined &&
      cached.resolvedPath === result.resolvedPath &&
      cached.sizeBytes === result.sizeBytes
        ? { previewText: cached.previewText, truncated: cached.truncated }
        : null
    const doc: DeliverableArtifactDocument = {
      file: result.file,
      name: result.name,
      resolvedPath: result.resolvedPath,
      sizeBytes: result.sizeBytes,
      extension: result.extension,
      mimeKind: result.mimeKind,
      previewable: result.previewable,
      truncated: preservedPreview ? preservedPreview.truncated : result.truncated,
      ...(result.previewText !== undefined
        ? { previewText: result.previewText }
        : preservedPreview
          ? { previewText: preservedPreview.previewText }
          : {})
    }
    remember(key, doc)
    return { ok: true, artifact: doc }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}
