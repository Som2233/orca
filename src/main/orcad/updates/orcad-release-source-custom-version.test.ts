import { describe, expect, it } from 'vitest'
import { resolveOrcadReleaseTarget } from './orcad-release-source'

const DIGEST = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const ASSET = 'orca-server-linux-x64.tar.gz'
const RELEASES = 'https://github.com/Som2233/orca/releases'

function createRedirectFetcher(latestTag: string): typeof fetch {
  return async (input) => {
    const url = String(input)
    if (url === `${RELEASES}/latest`) {
      return new Response(null, {
        status: 302,
        headers: { location: `${RELEASES}/tag/${latestTag}` }
      })
    }
    if (url === `${RELEASES}/tag/${latestTag}`) {
      return new Response(null, { status: 200 })
    }
    if (url === `${RELEASES}/download/${latestTag}/orca-server-sha256sums.txt`) {
      return new Response(`${DIGEST}  ${ASSET}\n`, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }
}

describe('resolveOrcadReleaseTarget custom release support', () => {
  it('accepts strict -custom.<n> tags resolved from /releases/latest', async () => {
    const result = await resolveOrcadReleaseTarget({
      arch: 'x64',
      fetcher: createRedirectFetcher('v1.4.315-custom.1')
    })
    expect(result).toEqual({
      available: true,
      release: {
        tag: 'v1.4.315-custom.1',
        version: '1.4.315-custom.1',
        assetName: ASSET,
        tarballUrl: `${RELEASES}/download/v1.4.315-custom.1/${ASSET}`,
        expectedSha256: DIGEST
      }
    })
  })

  it.each([
    'v1.4.315-rc.1',
    'v1.4.315-alpha.1',
    'v1.4.315-beta.1',
    'v1.4.315-hourly.202612110100',
    'v1.4.315-adhoc.20261211010000',
    'v1.4.315-custom.01',
    'v1.4.315-custom.0'
  ])('still rejects non-custom prerelease latest tag %s', async (tag) => {
    const result = await resolveOrcadReleaseTarget({
      arch: 'x64',
      fetcher: createRedirectFetcher(tag)
    })
    expect(result).toEqual({ available: false, reason: 'non-stable-latest' })
  })
})
