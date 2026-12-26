import { describe, expect, it } from 'vitest'
import { validateRemoteServerReleaseTarget } from './remote-server-release-target'
import { resolveHostPinnedRemoteTarget } from './updater-pinned-remote-target'

const TARGET = {
  currentVersion: '1.4.315-custom.1',
  hostPlatform: 'linux' as const,
  installMode: 'interactive' as const
}

const STABLE_POLICY = {
  teamPolicy: { orgIds: ['org'], updateChannel: 'stable' as const },
  emergencyFloor: null,
  memberChannel: null,
  getUpdateDelayDays: () => 0
}

const READY_DEPS = {
  probeTagReadiness: async () => ({ readiness: 'ready' as const, daemonProtocolVersion: null })
}

describe('validateRemoteServerReleaseTarget custom release support', () => {
  it('admits -custom.<n> targets on the stable channel without requiring prerelease opt-in', async () => {
    await expect(
      validateRemoteServerReleaseTarget('v1.4.315-custom.2', TARGET, {}, STABLE_POLICY, READY_DEPS)
    ).resolves.toEqual({ kind: 'target', targetTag: 'v1.4.315-custom.2', delayedUpdate: null })

    await expect(
      validateRemoteServerReleaseTarget(
        'v1.4.315-custom.10',
        { ...TARGET, currentVersion: '1.4.314' },
        {},
        { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: () => 0 },
        READY_DEPS
      )
    ).resolves.toEqual({ kind: 'target', targetTag: 'v1.4.315-custom.10', delayedUpdate: null })
  })

  it.each([
    'v1.4.316-rc.1',
    'v1.4.316-alpha.1',
    'v1.4.316-beta.1',
    'v1.4.316-custom.01',
    'v1.4.316-custom.0'
  ])('blocks non-custom prerelease target %s when stable channel is active', async (tag) => {
    await expect(
      validateRemoteServerReleaseTarget(tag, TARGET, {}, STABLE_POLICY, READY_DEPS)
    ).resolves.toEqual({ kind: 'refused', code: 'remote_update_policy_blocked' })
  })

  it.each(['v1.4.316-hourly.202612110100', 'v1.4.316-adhoc.20261211010000'])(
    'refuses dedicated dev-channel target %s',
    async (tag) => {
      await expect(
        validateRemoteServerReleaseTarget(tag, TARGET, {}, STABLE_POLICY, READY_DEPS)
      ).resolves.toEqual({ kind: 'refused', code: 'remote_update_requested_version_unavailable' })
    }
  )

  it('admits pinned custom release targets on stable team channel in resolveHostPinnedRemoteTarget', async () => {
    await expect(
      resolveHostPinnedRemoteTarget({
        rawTag: 'v1.4.323-custom.2',
        currentVersion: '1.4.323-custom.1',
        variant: 'default',
        team: STABLE_POLICY.teamPolicy,
        includePrereleaseActive: false,
        memberChannel: null,
        getUpdateDelayDays: () => 0,
        isStillActive: () => true,
        probeManifest: async () => ({ readiness: 'ready', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({
      kind: 'ready',
      tag: 'v1.4.323-custom.2',
      includePrerelease: false,
      delayedUpdate: null
    })

    await expect(
      resolveHostPinnedRemoteTarget({
        rawTag: 'v1.4.323-custom.1',
        currentVersion: '1.4.315-custom.10',
        variant: 'default',
        team: STABLE_POLICY.teamPolicy,
        includePrereleaseActive: false,
        memberChannel: null,
        getUpdateDelayDays: () => 0,
        isStillActive: () => true,
        probeManifest: async () => ({ readiness: 'ready', daemonProtocolVersion: null })
      })
    ).resolves.toEqual({
      kind: 'ready',
      tag: 'v1.4.323-custom.1',
      includePrerelease: false,
      delayedUpdate: null
    })
  })
})
