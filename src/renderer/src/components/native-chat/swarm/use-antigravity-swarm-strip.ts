// Lifecycle hook for the Antigravity in-chat Swarm progress strip.
// Runs at most one lightweight async probe on mount (zero polling on ordinary chats);
// activates live fs.watch subscription only when a Swarm exists or `/swarm` is accepted,
// with a bounded 45s discovery timeout and immediate teardown on terminal errors.

import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type {
  AntigravitySwarmReadError,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent,
  SwarmMember,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

const SWARM_SLASH_PROMPT_RE = /^\/swarm(?:\s|$)/i
const SWARM_RPC_TIMEOUT_MS = 15_000
export const SWARM_DISCOVERY_TIMEOUT_MS = 45_000

export function isSwarmSlashPrompt(text: string): boolean {
  return SWARM_SLASH_PROMPT_RE.test(text.trimStart())
}

/** Triggers Swarm discovery ONLY after an Antigravity `/swarm` send is actually accepted. */
export function notifySwarmDiscoveryIfAccepted(
  agent: string,
  text: string,
  outcome: boolean | 'queued' | Promise<boolean>,
  onAccepted: () => void
): void {
  if (agent !== 'antigravity' || !isSwarmSlashPrompt(text)) {
    return
  }
  if (typeof outcome === 'object' && outcome !== null && 'then' in outcome) {
    void outcome.then(
      (accepted) => {
        if (accepted !== false) {
          onAccepted()
        }
      },
      () => {}
    )
    return
  }
  if (outcome !== false) {
    onAccepted()
  }
}

export type GroupedSwarmMembers = {
  working: SwarmMember[]
  sleeping: SwarmMember[]
  inactive: SwarmMember[]
}

export function groupSwarmMembers(members: readonly SwarmMember[]): GroupedSwarmMembers {
  const working: SwarmMember[] = []
  const sleeping: SwarmMember[] = []
  const inactive: SwarmMember[] = []
  for (const member of members) {
    if (member.status === 'working') {
      working.push(member)
    } else if (member.status === 'waiting') {
      sleeping.push(member)
    } else {
      inactive.push(member)
    }
  }
  return { working, sleeping, inactive }
}

function isTerminalError(error: AntigravitySwarmReadError): boolean {
  return error === 'unsupported_location' || error === 'session_not_found'
}

function isSwarmMethodNotFound(error: unknown): boolean {
  if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
    return true
  }
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error.code === 'method_not_found' || error.code === 'METHOD_NOT_FOUND')
  )
}

function isSwarmStreamEvent(value: unknown): value is AntigravitySwarmStreamEvent {
  if (!value || typeof value !== 'object' || !('type' in value)) {
    return false
  }
  return (
    value.type === 'snapshot' ||
    value.type === 'none' ||
    value.type === 'error' ||
    value.type === 'end'
  )
}

function targetIdentity(sessionId: string, runtimeTarget: RuntimeClientTarget): string {
  const host = runtimeTarget.kind === 'local' ? 'local' : `env:${runtimeTarget.environmentId}`
  return `${host}:${sessionId}`
}

type SwarmStripState = {
  identity: string
  snapshot: SwarmSnapshot | null
  subscribed: boolean
  unsupported: boolean
  terminalError: boolean
  timedOutSeq: number
}

const emptyState = (identity: string): SwarmStripState => ({
  identity,
  snapshot: null,
  subscribed: false,
  unsupported: false,
  terminalError: false,
  timedOutSeq: 0
})

export function useAntigravitySwarmStrip(args: {
  sessionId: string
  runtimeTarget: RuntimeClientTarget
  swarmSubmittedSeq: number
  subagentCount: number
  discoveryTimeoutMs?: number
}): SwarmSnapshot | null {
  const {
    sessionId,
    runtimeTarget,
    swarmSubmittedSeq,
    subagentCount,
    discoveryTimeoutMs = SWARM_DISCOVERY_TIMEOUT_MS
  } = args
  const identity = targetIdentity(sessionId, runtimeTarget)
  const [state, setState] = useState<SwarmStripState>(() => emptyState(identity))

  const activeState = state.identity === identity ? state : emptyState(identity)
  const blocked = activeState.unsupported || activeState.terminalError
  const discoveryActive =
    !blocked &&
    swarmSubmittedSeq > 0 &&
    activeState.snapshot === null &&
    activeState.timedOutSeq !== swarmSubmittedSeq
  const shouldSubscribe = !blocked && (activeState.subscribed || discoveryActive)

  // Bounded post-`/swarm` discovery window: stop subscribing if no swarm materializes in time.
  useEffect(() => {
    if (!sessionId || !discoveryActive) {
      return
    }
    const timer = setTimeout(() => {
      setState((prev) => {
        const base = prev.identity === identity ? prev : emptyState(identity)
        if (base.snapshot !== null) {
          return base
        }
        return { ...base, subscribed: false, timedOutSeq: swarmSubmittedSeq }
      })
    }, discoveryTimeoutMs)
    return () => {
      clearTimeout(timer)
    }
  }, [identity, sessionId, discoveryActive, swarmSubmittedSeq, discoveryTimeoutMs])

  // Lightweight one-shot async probe on session mount or when new subagent activity appears.
  // Never starts a recurring poll timer when no Swarm exists on disk.
  useEffect(() => {
    if (!sessionId || blocked || shouldSubscribe) {
      return
    }
    let cancelled = false
    const target: SwarmTarget = { kind: 'session', sessionId }
    void callRuntimeRpc<AntigravitySwarmReadResult>(
      runtimeTarget,
      'antigravitySwarm.read',
      { target },
      { timeoutMs: SWARM_RPC_TIMEOUT_MS, background: true }
    )
      .then((result) => {
        if (cancelled) {
          return
        }
        if (!result.ok) {
          if (isTerminalError(result.error)) {
            setState({ ...emptyState(identity), terminalError: true })
          }
          return
        }
        if (result.status === 'snapshot') {
          setState({
            ...emptyState(identity),
            snapshot: result.snapshot,
            subscribed: true
          })
        } else if (result.status === 'none') {
          setState((prev) =>
            prev.identity === identity && prev.snapshot === null
              ? prev
              : {
                  ...emptyState(identity),
                  timedOutSeq: prev.identity === identity ? prev.timedOutSeq : 0
                }
          )
        }
      })
      .catch((error) => {
        if (!cancelled && isSwarmMethodNotFound(error)) {
          setState({ ...emptyState(identity), unsupported: true })
        }
      })
    return () => {
      cancelled = true
    }
  }, [identity, sessionId, runtimeTarget, subagentCount, blocked, shouldSubscribe])

  // Ref-counted live subscription activated only when a Swarm exists or `/swarm` was accepted.
  useEffect(() => {
    if (!sessionId || !shouldSubscribe) {
      return
    }
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    const target: SwarmTarget = { kind: 'session', sessionId }

    void subscribeRuntimeRpc(
      runtimeTarget,
      'antigravitySwarm.subscribe',
      { target },
      {
        onEvent: (raw) => {
          if (cancelled || !isSwarmStreamEvent(raw)) {
            return
          }
          if (raw.type === 'snapshot') {
            setState({
              ...emptyState(identity),
              snapshot: raw.snapshot,
              subscribed: true
            })
          } else if (raw.type === 'none') {
            setState((prev) => {
              const base = prev.identity === identity ? prev : emptyState(identity)
              return { ...base, snapshot: null }
            })
          } else if (raw.type === 'error' && isTerminalError(raw.reason)) {
            setState({ ...emptyState(identity), terminalError: true })
          }
        },
        onError: (error) => {
          if (!cancelled && isSwarmMethodNotFound(error)) {
            setState({ ...emptyState(identity), unsupported: true })
          }
        },
        onClose: () => {}
      }
    )
      .then((handle) => {
        if (cancelled) {
          handle.unsubscribe()
        } else {
          unsubscribe = handle.unsubscribe
        }
      })
      .catch((error) => {
        if (!cancelled && isSwarmMethodNotFound(error)) {
          setState({ ...emptyState(identity), unsupported: true })
        }
      })

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [identity, sessionId, runtimeTarget, shouldSubscribe])

  return activeState.snapshot
}
