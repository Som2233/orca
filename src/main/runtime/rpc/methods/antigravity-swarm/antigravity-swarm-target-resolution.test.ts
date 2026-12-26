import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { RpcContext } from '../../core'

const requireInstalledStructuredHostMock = vi.fn()
const getStructuredAgentSessionHostMock = vi.fn()

vi.mock('../structured-sessions/creation/structured-agent-session-gate', () => ({
  requireInstalledStructuredHost: (...args: unknown[]) =>
    requireInstalledStructuredHostMock(...args)
}))

vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => getStructuredAgentSessionHostMock()
  })
)

import {
  authorizeSwarmTarget,
  buildSwarmWatcherResolver
} from './antigravity-swarm-target-resolution'

function stubRpcContext(): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: requireInstalledStructuredHost is mocked in this unit test and never dereferences RpcContext fields.
  return {} as RpcContext
}

describe('antigravity-swarm target authorization and runtime resolver', () => {
  it('authorizes each subscriber independently and rejects WSL or unauthorized callers', async () => {
    requireInstalledStructuredHostMock.mockRejectedValueOnce(new Error('denied'))
    expect(
      await authorizeSwarmTarget(stubRpcContext(), { kind: 'session', sessionId: 's-1' })
    ).toEqual({ ok: false, error: 'unavailable' })

    requireInstalledStructuredHostMock.mockResolvedValueOnce({
      deps: {
        store: {
          getConversation: () => ({
            provider: 'antigravity',
            location: { executionHostId: LOCAL_EXECUTION_HOST_ID, wslDistro: 'Ubuntu' },
            providerHandleChain: []
          })
        }
      }
    })
    expect(
      await authorizeSwarmTarget(stubRpcContext(), { kind: 'session', sessionId: 's-wsl' })
    ).toEqual({ ok: false, error: 'unsupported_location' })

    requireInstalledStructuredHostMock.mockResolvedValueOnce({
      deps: {
        store: {
          getConversation: () => ({
            provider: 'antigravity',
            location: { executionHostId: LOCAL_EXECUTION_HOST_ID, wslDistro: null },
            providerHandleChain: []
          })
        }
      }
    })
    expect(
      await authorizeSwarmTarget(stubRpcContext(), { kind: 'session', sessionId: 's-ok' })
    ).toEqual({ ok: true })
  })

  it('resolves watcher targets from the live host registry without capturing an RpcContext', async () => {
    getStructuredAgentSessionHostMock.mockReturnValueOnce(null)
    const { resolver } = buildSwarmWatcherResolver({ kind: 'session', sessionId: 's-live' })
    expect(await resolver()).toEqual({ ok: false, reason: 'unavailable' })

    getStructuredAgentSessionHostMock.mockReturnValueOnce({
      deps: { store: { getConversation: () => null } }
    })
    expect(await resolver()).toEqual({ ok: false, reason: 'session_not_found' })
  })
})
