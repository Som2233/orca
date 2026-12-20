import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { netRequestMock } = vi.hoisted(() => ({ netRequestMock: vi.fn() }))

vi.mock('electron', () => ({ net: { request: netRequestMock } }))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ proxySession: () => null })
}))

import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'

const READY_PROBE = async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })

function stubLatestRedirect(redirectUrl: string): string[] {
  const requestedUrls: string[] = []
  netRequestMock.mockImplementationOnce(({ url }: { url: string }) => {
    requestedUrls.push(url)
    const request = Object.assign(new EventEmitter(), {
      abort: () => {},
      end: () => {
        queueMicrotask(() => {
          request.emit('redirect', 302, 'HEAD', redirectUrl)
        })
      }
    })
    return request
  })
  return requestedUrls
}

describe('fetchLatestStableReleaseTag custom release fallback', () => {
  beforeEach(() => {
    netRequestMock.mockReset()
  })

  it.each(['v1.4.315', 'v1.4.315-custom.1', 'v1.4.315-custom.10', 'v0.0.1-custom.1'])(
    'resolves %s from Som2233/orca latest redirect',
    async (tag) => {
      const requestedUrls = stubLatestRedirect(
        `https://github.com/Som2233/orca/releases/tag/${tag}`
      )
      await expect(
        fetchLatestStableReleaseTag('1.4.314-custom.1', undefined, {
          probeTagReadiness: READY_PROBE
        })
      ).resolves.toEqual({ tag })
      expect(requestedUrls).toEqual(['https://github.com/Som2233/orca/releases/latest'])
    }
  )

  it.each([
    'v1.4.315-rc.1',
    'v1.4.315-alpha.1',
    'v1.4.315-beta.1',
    'v1.4.315-hourly.202612110100',
    'v1.4.315-adhoc.20261211010000',
    'v1.4.315-custom.0',
    'v1.4.315-custom.01',
    'v01.4.315-custom.1',
    'v1.04.315-custom.1',
    'v1.4.315-custom.1-rc.1'
  ])('still rejects non-custom prerelease tag %s', async (tag) => {
    stubLatestRedirect(`https://github.com/Som2233/orca/releases/tag/${tag}`)
    await expect(
      fetchLatestStableReleaseTag('1.4.314-custom.1', undefined, {
        probeTagReadiness: READY_PROBE
      })
    ).resolves.toEqual({ tag: null })
  })

  it('rejects redirects targeting upstream stablyai/orca', async () => {
    stubLatestRedirect('https://github.com/stablyai/orca/releases/tag/v1.4.315')
    await expect(
      fetchLatestStableReleaseTag('1.4.314-custom.1', undefined, {
        probeTagReadiness: READY_PROBE
      })
    ).resolves.toEqual({ tag: null })
  })
})
