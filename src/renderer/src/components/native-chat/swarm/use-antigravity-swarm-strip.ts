// Lifecycle hook for the Antigravity in-chat Swarm progress strip.
// Runs at most one lightweight async probe on mount (zero polling on ordinary chats);
// activates live fs.watch subscription only when a Swarm exists or `/swarm` is submitted.

import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import type {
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

export function isSwarmSlashPrompt(text: string): boolean {
  return SWARM_SLASH_PROMPT_RE.test(text.trimStart())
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

export function useAntigravitySwarmStrip(args: {
  sessionId: string
  runtimeTarget: RuntimeClientTarget
  swarmSubmittedSeq: number
  subagentCount: number
}): SwarmSnapshot | null {
  const { sessionId, runtimeTarget, swarmSubmittedSeq, subagentCount } = args
  const identity = targetIdentity(sessionId, runtimeTarget)
  const [state, setState] = useState<{
    identity: string
    snapshot: SwarmSnapshot | null
    subscribed: boolean
    unsupported: boolean
  }>(() => ({
    identity,
    snapshot: null,
    subscribed: false,
    unsupported: false
  }))

  const activeState =
    state.identity === identity
      ? state
      : { identity, snapshot: null, subscribed: false, unsupported: false }

  const shouldSubscribe = activeState.subscribed || swarmSubmittedSeq > 0

  // Lightweight one-shot async probe on session mount or when new subagent activity appears.
  // Never starts a recurring poll timer when no Swarm exists on disk.
  useEffect(() => {
    if (!sessionId || activeState.unsupported || shouldSubscribe) {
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
          if (result.error === 'unsupported_location' || result.error === 'session_not_found') {
            setState({ identity, snapshot: null, subscribed: false, unsupported: false })
          }
          return
        }
        if (result.status === 'snapshot') {
          setState({
            identity,
            snapshot: result.snapshot,
            subscribed: true,
            unsupported: false
          })
        } else if (result.status === 'none') {
          setState((prev) =>
            prev.identity === identity && prev.snapshot === null
              ? prev
              : { identity, snapshot: null, subscribed: false, unsupported: false }
          )
        }
      })
      .catch((error) => {
        if (cancelled) {
          return
        }
        if (isSwarmMethodNotFound(error)) {
          setState({ identity, snapshot: null, subscribed: false, unsupported: true })
        }
      })
    return () => {
      cancelled = true
    }
  }, [identity, sessionId, runtimeTarget, subagentCount, activeState.unsupported, shouldSubscribe])

  // Ref-counted live subscription activated only when a Swarm exists or `/swarm` was submitted.
  useEffect(() => {
    if (!sessionId || activeState.unsupported || !shouldSubscribe) {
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
              identity,
              snapshot: raw.snapshot,
              subscribed: true,
              unsupported: false
            })
          } else if (raw.type === 'none') {
            setState((prev) => ({
              identity,
              snapshot: null,
              subscribed: prev.identity === identity ? prev.subscribed : false,
              unsupported: false
            }))
          } else if (
            raw.type === 'error' &&
            (raw.reason === 'session_not_found' || raw.reason === 'unsupported_location')
          ) {
            setState({ identity, snapshot: null, subscribed: false, unsupported: false })
          }
        },
        onError: (error) => {
          if (cancelled) {
            return
          }
          if (isSwarmMethodNotFound(error)) {
            setState({ identity, snapshot: null, subscribed: false, unsupported: true })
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
          setState({ identity, snapshot: null, subscribed: false, unsupported: true })
        }
      })

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [identity, sessionId, runtimeTarget, activeState.unsupported, shouldSubscribe])

  return activeState.snapshot
}
