// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  useTranslate: () => (_key: string, fallback?: string, vars?: Record<string, unknown>) => {
    let text = fallback ?? _key
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{{${k}}}`, String(v))
      }
    }
    return text
  }
}))

import { NativeChatAntigravitySwarmStrip } from './NativeChatSwarmStrip'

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
      failure: null,
      transcriptMtime: 200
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
      id: 'sys-backend-1-approval',
      kind: 'approval',
      member: 'backend-1',
      conversationId: 'worker-conv-1',
      detail: 'Approve migration'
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
    cleanup()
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
        subagentCount={0}
      />
    )

    await waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1))
    expect(subscribeRuntimeRpcMock).not.toHaveBeenCalled()
    expect(container.firstChild).toBeNull()
  })

  it('shows progress strip, expands working/sleeping groups, opens subagent on click, and unsubscribes on unmount', async () => {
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
        subagentCount={1}
      />
    )

    const toggle = await screen.findByRole('button', { name: /Auth Refactor/i })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('1/2')).toBeTruthy()
    expect(screen.getByText('Working 1')).toBeTruthy()
    expect(screen.getByText('Sleeping 1')).toBeTruthy()
    await waitFor(() => expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1))

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Waiting for @mention/i)).toBeTruthy()
    expect(screen.getByText(/Stopped \/ finished · 1/i)).toBeTruthy()

    const workerBtn = screen.getByRole('button', { name: /backend-1/i })
    fireEvent.click(workerBtn)
    expect(openNativeChatSubagentMock).toHaveBeenCalledWith('pane-swarm', 'worker-conv-1')

    unmount()
    expect(unsubMock).toHaveBeenCalledTimes(1)
  })

  it('activates subscription only after /swarm is submitted and stays hidden until snapshot arrives', async () => {
    const unsubMock = vi.fn()
    let emitEvent: ((ev: unknown) => void) | null = null
    callRuntimeRpcMock.mockResolvedValueOnce({
      ok: true,
      status: 'none'
    } satisfies AntigravitySwarmReadResult)
    subscribeRuntimeRpcMock.mockImplementationOnce(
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

    const { container, rerender } = render(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-fresh"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-fresh"
        swarmSubmittedSeq={0}
        subagentCount={0}
      />
    )
    await waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1))
    expect(subscribeRuntimeRpcMock).not.toHaveBeenCalled()
    expect(container.firstChild).toBeNull()

    rerender(
      <NativeChatAntigravitySwarmStrip
        sessionId="sess-fresh"
        runtimeTarget={{ kind: 'local' }}
        paneKey="pane-fresh"
        swarmSubmittedSeq={1}
        subagentCount={0}
      />
    )
    await waitFor(() => expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1))
    expect(container.firstChild).toBeNull()

    act(() => {
      emitEvent?.({ type: 'snapshot', etag: SAMPLE_SNAPSHOT.etag, snapshot: SAMPLE_SNAPSHOT })
    })
    expect(await screen.findByRole('button', { name: /Auth Refactor/i })).toBeTruthy()
  })
})
