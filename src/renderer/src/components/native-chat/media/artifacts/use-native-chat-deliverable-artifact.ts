import { useCallback, useEffect, useRef, useState } from 'react'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  isRetryableDeliverableArtifactFailure,
  peekCachedDeliverableArtifact,
  readDeliverableArtifact,
  type DeliverableArtifactDocument,
  type DeliverableArtifactIdentity
} from './native-chat-deliverable-artifact-client'

export type DeliverableArtifactCardState =
  | { status: 'loading' }
  | { status: 'ready'; artifact: DeliverableArtifactDocument }
  | { status: 'unavailable'; retryable?: boolean }

type ScopedArtifactCardState = {
  identityKey: string
  state: DeliverableArtifactCardState
}

/** Bounded waits before retrying a transient read failure (streaming race or restart recovery). */
export const NATIVE_CHAT_DELIVERABLE_ARTIFACT_RETRY_DELAYS_MS = [1_500, 4_000, 10_000] as const

export function deliverableArtifactIdentityKey(identity: DeliverableArtifactIdentity): string {
  const environmentId =
    identity.target.kind === 'environment' ? identity.target.environmentId : null
  return JSON.stringify([environmentId, identity.sessionId, identity.file])
}

export function waitForDeliverableRetry(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(!signal.aborted), ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      { once: true }
    )
  })
}

function initialCardState(identity: DeliverableArtifactIdentity): DeliverableArtifactCardState {
  const cached = peekCachedDeliverableArtifact(identity)
  return cached ? { status: 'ready', artifact: cached } : { status: 'loading' }
}

function mergeReadyArtifact(
  current: DeliverableArtifactCardState,
  incoming: DeliverableArtifactDocument
): DeliverableArtifactDocument {
  if (
    current.status === 'ready' &&
    current.artifact.previewText !== undefined &&
    incoming.previewText === undefined
  ) {
    return {
      ...incoming,
      previewText: current.artifact.previewText,
      truncated: current.artifact.truncated
    }
  }
  return incoming
}

function selectRemoteContactKey(entry: RuntimeEnvironmentStatus | undefined): string {
  return entry?.snapshot?.verification === 'verified' && entry.snapshot.transport === 'ready'
    ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
    : ''
}

async function loadDeliverableWithRetries(
  identity: DeliverableArtifactIdentity,
  identityKey: string,
  signal: AbortSignal,
  setScoped: (
    update: (current: ScopedArtifactCardState | null) => ScopedArtifactCardState | null
  ) => void,
  initialFresh: boolean
): Promise<void> {
  for (let retry = 0; ; retry += 1) {
    const outcome = await readDeliverableArtifact(identity, {
      includePreview: false,
      fresh: initialFresh || retry > 0,
      signal
    })
    if (signal.aborted) {
      return
    }
    if (outcome.ok) {
      setScoped((current) => {
        const existing: DeliverableArtifactCardState =
          current?.identityKey === identityKey ? current.state : { status: 'loading' }
        return {
          identityKey,
          state: { status: 'ready', artifact: mergeReadyArtifact(existing, outcome.artifact) }
        }
      })
      return
    }
    const retryable = isRetryableDeliverableArtifactFailure(outcome.reason)
    setScoped((current) =>
      current?.identityKey === identityKey &&
      current.state.status === 'ready' &&
      outcome.reason === 'unavailable'
        ? current
        : { identityKey, state: { status: 'unavailable', retryable } }
    )
    const delay = retryable ? NATIVE_CHAT_DELIVERABLE_ARTIFACT_RETRY_DELAYS_MS[retry] : undefined
    if (delay === undefined || !(await waitForDeliverableRetry(delay, signal))) {
      return
    }
  }
}

/** Load deliverable artifact metadata with bounded background retries and remote reconnect recovery. */
export function useNativeChatDeliverableArtifact(identity: DeliverableArtifactIdentity): {
  identityKey: string
  state: DeliverableArtifactCardState
  setReadyArtifact: (artifact: DeliverableArtifactDocument, forIdentityKey?: string) => void
} {
  const { sessionId, file } = identity
  const environmentId =
    identity.target.kind === 'environment' ? identity.target.environmentId : null
  const identityKey = deliverableArtifactIdentityKey(identity)
  const [scoped, setScoped] = useState<ScopedArtifactCardState | null>(() => {
    const cached = peekCachedDeliverableArtifact(identity)
    return cached ? { identityKey, state: { status: 'ready', artifact: cached } } : null
  })
  const state = scoped?.identityKey === identityKey ? scoped.state : initialCardState(identity)

  const watchRemoteReconnect =
    environmentId !== null &&
    (state.status === 'loading' || (state.status === 'unavailable' && state.retryable === true))
  const remoteContactKey = useRuntimeHostStatusSelector(
    watchRemoteReconnect ? environmentId : null,
    selectRemoteContactKey
  )
  const [reconnectState, setReconnectState] = useState<{ identityKey: string; count: number }>({
    identityKey,
    count: 0
  })
  const reconnects = reconnectState.identityKey === identityKey ? reconnectState.count : 0
  const lastRemoteContactKeyRef = useRef<{ identityKey: string; contactKey: string } | null>(null)
  useEffect(() => {
    if (!watchRemoteReconnect) {
      lastRemoteContactKeyRef.current = null
      return
    }
    const previous =
      lastRemoteContactKeyRef.current?.identityKey === identityKey
        ? lastRemoteContactKeyRef.current.contactKey
        : null
    lastRemoteContactKeyRef.current = { identityKey, contactKey: remoteContactKey }
    if (previous !== null && remoteContactKey !== '' && remoteContactKey !== previous) {
      setReconnectState((current) => ({
        identityKey,
        count: current.identityKey === identityKey ? current.count + 1 : 1
      }))
    }
  }, [identityKey, watchRemoteReconnect, remoteContactKey])

  const activeIdentityRef = useRef<string | null>(identityKey)
  useEffect(() => {
    activeIdentityRef.current = identityKey
    const identityNow: DeliverableArtifactIdentity = {
      target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
      sessionId,
      file
    }
    const abort = new AbortController()
    void loadDeliverableWithRetries(
      identityNow,
      identityKey,
      abort.signal,
      setScoped,
      reconnects > 0
    )
    return () => {
      abort.abort()
      if (activeIdentityRef.current === identityKey) {
        activeIdentityRef.current = null
      }
    }
  }, [environmentId, file, identityKey, reconnects, sessionId])

  const setReadyArtifact = useCallback(
    (artifact: DeliverableArtifactDocument, forIdentityKey: string = identityKey): void => {
      if (activeIdentityRef.current !== forIdentityKey) {
        return
      }
      setScoped((current) => {
        const existing: DeliverableArtifactCardState =
          current?.identityKey === forIdentityKey ? current.state : { status: 'loading' }
        return {
          identityKey: forIdentityKey,
          state: { status: 'ready', artifact: mergeReadyArtifact(existing, artifact) }
        }
      })
    },
    [identityKey]
  )

  return {
    identityKey,
    state,
    setReadyArtifact
  }
}
