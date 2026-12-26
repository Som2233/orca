// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type {
  AntigravitySwarmReadResult,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'

const callRuntimeRpcMock = vi.fn()
const subscribeRuntimeRpcMock = vi.fn()
const openNativeChatSubagentMock = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: (...args: unknown[]) => subscribeRuntimeRpcMock(...args)
}))

vi.mock('../subagents/native-chat-open-subagent', () => ({
  openNativeChatSubagent: (...args: unknown[]) => openNativeChatSubagentMock(...args)
}))

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string, fallback?: string, vars?: Record<string, unknown>) => {
    const custom: Record<string, string> = {
      'components.native-chat.swarm.attention.modelError': 'Localized model error',
      'components.native-chat.swarm.attention.stepFailed': 'Localized step failed'
    }
    let text = custom[key] ?? fallback ?? key
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{{${k}}}`, String(v))
      }
    }
    return text
  }
}))

import { NativeChatAntigravitySwarmStrip } from './NativeChatSwarmStrip'
import { notifySwarmDiscoveryIfAccepted } from './use-antigravity-swarm-strip'

const SAMPLE_ROSTER: StructuredAgentSubagentRoster = new Map([
  [
    'worker-conv-1',
    {
      entry: { id: 'worker-conv-1', label: 'backend-1', state: 'working' },
      rosterItemId: 'item-1',
      rosterPosition: { sequence: 1, index: 0 },
      rosterRevision: 1
    }
  ]
])

const SAMPLE_SNAPSHOT: SwarmSnapshot = {
  id: 'coord-conv-1',
  title: 'Auth Refactor',
  sourceAnchor: { backend: 'local', swarmId: 'coord-conv-1', db: '', isLocal: true },
  etag: 'etag-1',
  members: [
    {
      name: 'coordinator',
      conversationId: 'coord-conv-1',
      model: 'gemini-pro',
      role: 'coordinator',
      roleWorker: false,
      wakeMode: 'mentions',
      status: 'waiting',
      killed: false,
      waitSince: 0,
      replied: false,
      replyAsk: '',
      failure: null,
      transcriptMtime: 100
    },
    {
      name: 'backend-1',
      conversationId: 'worker-conv-1',
      model: 'gemini-flash',
      role: 'worker',
      roleWorker: false,
      wakeMode: '',
      status: 'working',
      killed: false,
      waitSince: 0,
      replied: false,
      replyAsk: '',
      failure: { kind: 'error', text: '', reasonCode: 'model_error' },
      transcriptMtime: 200
    },
    {
      name: 'untracked-worker',
      conversationId: 'worker-not-in-roster',
      model: 'gemini-flash',
      role: 'worker',
      roleWorker: false,
      wakeMode: 'mentions',
      status: 'waiting',
      killed: false,
      waitSince: 0,
      replied: false,
      replyAsk: '',
      failure: null,
      transcriptMtime: 150
    },
    {
      name: 'reviewer-1',
      conversationId: 'worker-conv-2',
      model: 'gemini-flash',
      role: 'worker',
      roleWorker: false,
      wakeMode: 'mentions',
      status: 'killed',
      killed: true,
      waitSince: 0,
      replied: false,
      replyAsk: '',
      failure: null,
      transcriptMtime: 50
    }
  ],
  plan: null,
  view: {
    goal: { title: 'Auth Refactor', line: 'Migrate session storage' },
    headline: '',
    workstreams: [
      { title: 'Schema', state: 'done', owners: ['backend-1'], note: '' },
      { title: 'Tests', state: 'active', owners: ['backend-1'], note: '' }
    ]
  },
  viewError: '',
  systemAttention: [
    {
      id: 'sys-backend-1-error',
      kind: 'error',
      member: 'backend-1',
      conversationId: 'worker-conv-1',
      detail: '',
      reasonCode: 'model_error'
    }
  ]
}

describe('NativeChatAntigravitySwarmStrip', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    subscribeRuntimeRpcMock.mockReset()
    openNativeChatSubagentMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
  })

  it('triggers Swarm discovery ONLY when an Antigravity /swarm send is accepted', async () => {
    const onAccepted = vi.fn()
    notifySwarmDiscoveryIfAccepted('antigravity', '/swarm fix bugs', false, onAccepted)
    notifySwarmDiscoveryIfAccepted('codex', '/swarm fix bugs', true, onAccepted)
    notifySwarmDiscoveryIfAccepted('antigravity', 'hello world', true, onAccepted)
    notifySwarmDiscoveryIfAccepted(
      'antigravity',
      '/swarm fix bugs',
      Promise.resolve(false),
      onAccepted
    )
    await Promise.resolve()
    expect(onAccepted).not.toHaveBeenCalled()

    notifySwarmDiscoveryIfAccepted('antigravity', '/swarm fix bugs', 'queued', onAccepted)
    notifySwarmDiscoveryIfAccepted(
      'antigravity',
      '/swarm build ui',
      Promise.resolve(true),
      onAccepted
    )
    await Promise.resolve()
    expect(onAccepted).toHaveBeenCalledTimes(2)
  })

  it('renders nothing (0px) and starts ZERO subscriptions when no Swarm exists on disk', async () => {
    const noneResult: AntigravitySwarmReadResult = { ok: true, status: 'none' }
    callRuntimeRpcMock.mockResolvedValueOnce(noneResult)

    const { container } = render(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-ordinary"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-1"
        swarmSubmittedSeq={0}
      />
    )

    await waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1))
    expect(subscribeRuntimeRpcMock).not.toHaveBeenCalled()
    expect(container.firstChild).toBeNull()
  })

  it('renders coordinator & non-roster members as non-interactive rows, localizes reasonCode tooltip, and opens only inspectable workers', async () => {
    const unsubMock = vi.fn()
    callRuntimeRpcMock.mockResolvedValueOnce({
      ok: true,
      status: 'snapshot',
      etag: SAMPLE_SNAPSHOT.etag,
      snapshot: SAMPLE_SNAPSHOT
    } satisfies AntigravitySwarmReadResult)
    subscribeRuntimeRpcMock.mockResolvedValueOnce({ unsubscribe: unsubMock })

    const { unmount } = render(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-swarm"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-swarm"
        swarmSubmittedSeq={0}
        subagentRoster={SAMPLE_ROSTER}
      />
    )

    const toggle = await screen.findByRole('button', { name: /Auth Refactor/i })
    expect(screen.getByText('1/2')).toBeTruthy()
    expect(screen.getByText('Working 1')).toBeTruthy()
    expect(screen.getByText('Sleeping 2')).toBeTruthy()
    await waitFor(() => expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1))

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    // Coordinator and non-roster worker must be static non-interactive <div> rows, never <button>.
    const coordRow = document.querySelector('[data-swarm-member="coordinator"]')!
    expect(coordRow.tagName).toBe('DIV')
    fireEvent.click(coordRow)
    const untrackedRow = document.querySelector('[data-swarm-member="untracked-worker"]')!
    expect(untrackedRow.tagName).toBe('DIV')
    fireEvent.click(untrackedRow)
    expect(openNativeChatSubagentMock).not.toHaveBeenCalled()

    // Localized reasonCode tooltip (no hardcoded English 'model error' leak).
    const errorBadge = screen.getByTitle('Localized model error')
    expect(errorBadge).toBeTruthy()

    // Inspectable worker in subagentRoster opens native subagent drawer.
    const workerBtn = screen.getByRole('button', { name: /backend-1/i })
    fireEvent.click(workerBtn)
    expect(openNativeChatSubagentMock).toHaveBeenCalledWith('pane-swarm', 'worker-conv-1')

    unmount()
    expect(unsubMock).toHaveBeenCalledTimes(1)
  })

  it('auto-unsubscribes and resets discovery when /swarm creates no swarm before discovery timeout', async () => {
    vi.useFakeTimers()
    const unsubMock = vi.fn()
    callRuntimeRpcMock.mockResolvedValue({ ok: true, status: 'none' })
    subscribeRuntimeRpcMock.mockResolvedValue({ unsubscribe: unsubMock })

    const { container, rerender } = render(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-timeout"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-timeout"
        swarmSubmittedSeq={0}
        discoveryTimeoutMs={100}
      />
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(subscribeRuntimeRpcMock).not.toHaveBeenCalled()

    rerender(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-timeout"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-timeout"
        swarmSubmittedSeq={1}
        discoveryTimeoutMs={100}
      />
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(container.firstChild).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(120)
      await Promise.resolve()
    })
    expect(unsubMock).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes cleanly on terminal error and does not re-subscribe', async () => {
    const unsubMock = vi.fn()
    let emitEvent: ((ev: unknown) => void) | null = null
    callRuntimeRpcMock.mockResolvedValue({ ok: true, status: 'none' })
    subscribeRuntimeRpcMock.mockImplementation(
      async (
        _target: unknown,
        _method: unknown,
        _params: unknown,
        handlers: { onEvent: (ev: unknown) => void }
      ) => {
        emitEvent = handlers.onEvent
        return { unsubscribe: unsubMock }
      }
    )

    const { rerender } = render(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-wsl"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-wsl"
        swarmSubmittedSeq={1}
      />
    )
    await waitFor(() => expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1))

    act(() => {
      emitEvent?.({ type: 'error', reason: 'unsupported_location' })
    })
    await waitFor(() => expect(unsubMock).toHaveBeenCalledTimes(1))

    // Further /swarm submits for the same terminal session must not re-subscribe.
    rerender(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-wsl"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-wsl"
        swarmSubmittedSeq={2}
      />
    )
    await Promise.resolve()
    expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1)
  })
})
