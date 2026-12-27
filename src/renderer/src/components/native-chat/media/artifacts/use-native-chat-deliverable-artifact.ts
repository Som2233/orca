import { useEffect, useRef, useState } from 'react'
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

/** Bounded waits before retrying a transient read failure (streaming race or restart recovery). */
export const NATIVE_CHAT_DELIVERABLE_ARTIFACT_RETRY_DELAYS_MS = [1_500, 4_000, 10_000] as const

function waitFor(ms: number, signal: AbortSignal): Promise<boolean> {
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

function selectRemoteContactKey(entry: RuntimeEnvironmentStatus | undefined): string {
  return entry?.snapshot?.verification === 'verified' && entry.snapshot.transport === 'ready'
    ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
    : ''
}

async function loadDeliverableWithRetries(
  identity: DeliverableArtifactIdentity,
  signal: AbortSignal,
  setState: (
    update: (current: DeliverableArtifactCardState) => DeliverableArtifactCardState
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
      setState(() => ({ status: 'ready', artifact: outcome.artifact }))
      return
    }
    const retryable = isRetryableDeliverableArtifactFailure(outcome.reason)
    setState((current) =>
      current.status === 'ready' && outcome.reason === 'unavailable'
        ? current
        : { status: 'unavailable', retryable }
    )
    const delay = retryable ? NATIVE_CHAT_DELIVERABLE_ARTIFACT_RETRY_DELAYS_MS[retry] : undefined
    if (delay === undefined || !(await waitFor(delay, signal))) {
      return
    }
  }
}

/** Load deliverable artifact metadata with bounded background retries and remote reconnect recovery. */
export function useNativeChatDeliverableArtifact(identity: DeliverableArtifactIdentity): {
  state: DeliverableArtifactCardState
  setReadyArtifact: (artifact: DeliverableArtifactDocument) => void
} {
  const { sessionId, file } = identity
  const environmentId =
    identity.target.kind === 'environment' ? identity.target.environmentId : null
  const [state, setState] = useState<DeliverableArtifactCardState>(() => {
    const cached = peekCachedDeliverableArtifact(identity)
    return cached ? { status: 'ready', artifact: cached } : { status: 'loading' }
  })

  const watchRemoteReconnect =
    environmentId !== null &&
    (state.status === 'loading' || (state.status === 'unavailable' && state.retryable === true))
  const remoteContactKey = useRuntimeHostStatusSelector(
    watchRemoteReconnect ? environmentId : null,
    selectRemoteContactKey
  )
  const [reconnects, setReconnects] = useState(0)
  const lastRemoteContactKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!watchRemoteReconnect) {
      lastRemoteContactKeyRef.current = null
      return
    }
    const previous = lastRemoteContactKeyRef.current
    lastRemoteContactKeyRef.current = remoteContactKey
    if (previous !== null && remoteContactKey !== '' && remoteContactKey !== previous) {
      setReconnects((count) => count + 1)
    }
  }, [watchRemoteReconnect, remoteContactKey])

  useEffect(() => {
    const identityNow: DeliverableArtifactIdentity = {
      target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
      sessionId,
      file
    }
    const abort = new AbortController()
    void loadDeliverableWithRetries(identityNow, abort.signal, setState, reconnects > 0)
    return () => abort.abort()
  }, [environmentId, file, reconnects, sessionId])

  return {
    state,
    setReadyArtifact: (artifact) => setState({ status: 'ready', artifact })
  }
}
