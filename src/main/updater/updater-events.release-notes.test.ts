import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../shared/updater/update-status-types'
import type { ElectronAutoUpdater } from './electron-updater-loader'
import { UpdaterState } from './lifecycle/updater-state'
import { registerAutoUpdaterHandlers } from './updater-events'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.4.214',
    prependListener: vi.fn()
  },
  autoUpdater: new EventEmitter()
}))
vi.mock('./releases/updater-changelog', () => ({
  fetchChangelog: vi.fn(async () => null)
}))
vi.mock('./releases/updater-daemon-protocol-hold', () => ({
  updateInfoDaemonProtocolError: () => null
}))
vi.mock('./releases/updater-system-requirement', () => ({
  getUnsupportedSystemUpdate: () => null
}))
vi.mock('./linux-package/linux-package-downloaded-status', () => ({
  getRetainedLinuxPackageManualInstallStatus: () => null,
  resolveLinuxPackageDownloadedStatus: () => null,
  shouldIgnoreDownloadedUpdateEvent: () => false
}))
vi.mock('./linux-package/linux-update-package-type', () => ({
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('./linux-package/linux-package-update-recovery', () => ({
  clearTrackedLinuxPackageArtifact: vi.fn(),
  clearTrackedLinuxPackageArtifactForOtherVersion: vi.fn(),
  isInUpdaterPendingCache: () => false
}))
vi.mock('../cli/appimage/appimage-copy-pre-extraction', () => ({
  preExtractDownloadedAppImageUpdate: vi.fn(async () => {})
}))
vi.mock('../runtime/bun-aot-runtime-lifecycle', () => ({
  prestageBunAotRuntimeForUpdate: vi.fn(async () => {})
}))

class ReleaseNotesTrackingState extends UpdaterState {
  track(status: UpdateStatus): UpdateStatus {
    return this.applyTrackedReleaseNotes(status)
  }
}

function createHarness() {
  const autoUpdater = new EventEmitter()
  const tracker = new ReleaseNotesTrackingState()
  let currentStatus: UpdateStatus = { state: 'checking' }
  let availableReleaseUrl: string | null = null
  let availableVersion: string | null = null
  const publishedOffers: UpdateStatus[] = []
  const sentStatuses: UpdateStatus[] = []

  registerAutoUpdaterHandlers({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter satisfies the .on() surface used by registerAutoUpdaterHandlers.
    autoUpdater: autoUpdater as unknown as ElectronAutoUpdater,
    clearBackgroundCheckLaunchPending: vi.fn(),
    clearAvailableUpdateContext: () => {
      availableVersion = null
      availableReleaseUrl = null
    },
    consumeMissingManifestPrereleaseFallbackResult: () => null,
    getPublishingWindowLastGoodCheck: () => null,
    getMissingManifestPrereleaseFallbackUserInitiated: () => null,
    getCurrentStatus: () => currentStatus,
    getActiveUpdateCheckEventAttemptId: () => 1,
    getKnownReleaseUrl: () => availableReleaseUrl ?? undefined,
    getPendingInstallVersion: () => availableVersion ?? '',
    getUserInitiatedCheck: () => false,
    handleQuitAndInstallFailure: () => false,
    isQuitAndInstallHandoffActive: () => false,
    hasInstallableDownloadedVersion: () => availableVersion !== null,
    isLocalBuildCheck: () => false,
    isPinnedBuildCheck: () => false,
    shouldHandleUpdaterErrorEvent: () => true,
    clearUpdateAvailableEventPending: vi.fn(),
    isActiveUpdateCheckAttempt: (id) => id === 1,
    markUpdateCheckEventAttempt: () => true,
    markUpdateAvailableEventPending: vi.fn(),
    markMissingManifestPrereleaseFallbackChecking: vi.fn(),
    performQuitAndInstall: vi.fn(),
    commitStagedMacInstall: vi.fn(),
    finishMacStaging: () => null,
    failMacStaging: vi.fn(),
    isAwaitingMacStaging: () => false,
    isMacStagingDeferredToInstall: () => true,
    shouldAcceptDownloadedUpdate: () => true,
    watchMacStaging: vi.fn(),
    shouldDeferMacQuitForInstall: () => false,
    recordCompletedUpdateCheck: vi.fn(),
    restoreReleaseUpdateSource: vi.fn(),
    sendCheckFailureStatus: vi.fn(async () => {}),
    sendErrorStatus: vi.fn(),
    sendStatus: (status) => {
      const tracked = tracker.track(status)
      currentStatus = tracked
      sentStatuses.push(tracked)
    },
    publishUpdateOffer: (status) => {
      const tracked = tracker.track(status)
      currentStatus = tracked
      publishedOffers.push(tracked)
    },
    scheduleAutomaticUpdateCheck: vi.fn(),
    shouldSuppressMissingManifestPrereleaseFallbackEvent: () => false,
    suppressMissingManifestPrereleaseFallbackPromiseFailure: vi.fn(),
    setAvailableReleaseUrl: (url) => {
      availableReleaseUrl = url
    },
    setAvailableVersion: (version) => {
      availableVersion = version
    },
    setUserInitiatedCheck: vi.fn()
  })

  return { autoUpdater, tracker, publishedOffers, sentStatuses }
}

describe('registerAutoUpdaterHandlers releaseNotes forwarding', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('forwards sanitized releaseNotes across available, downloading, and downloaded without bleeding across versions', async () => {
    const { autoUpdater, tracker, publishedOffers, sentStatuses } = createHarness()

    autoUpdater.emit('update-available', {
      version: '1.4.315-custom.1',
      releaseNotes: '<script>alert(1)</script><h2>Highlights</h2><ul><li>Faster startup</li></ul>'
    })
    await vi.waitFor(() => {
      expect(publishedOffers).toHaveLength(1)
    })

    expect(publishedOffers[0]).toEqual({
      state: 'available',
      version: '1.4.315-custom.1',
      changelog: null,
      releaseNotes: 'Highlights\n\n- Faster startup'
    })

    autoUpdater.emit('download-progress', { percent: 42.4 })
    expect(sentStatuses.at(-1)).toEqual({
      state: 'downloading',
      percent: 42,
      version: '1.4.315-custom.1',
      releaseNotes: 'Highlights\n\n- Faster startup'
    })

    autoUpdater.emit('update-downloaded', {
      version: '1.4.315-custom.1',
      downloadedFile: 'orca-windows-setup.exe'
    })

    expect(sentStatuses.at(-1)).toEqual({
      state: 'downloaded',
      version: '1.4.315-custom.1',
      releaseUrl: undefined,
      releaseNotes: 'Highlights\n\n- Faster startup'
    })

    // A different version without notes must not inherit the previous version's cached notes.
    const nextVersionDownloading = tracker.track({
      state: 'downloading',
      percent: 10,
      version: '1.4.315-custom.2'
    })
    expect('releaseNotes' in nextVersionDownloading).toBe(false)
  })

  it('handles ReleaseNoteInfo[] arrays and omits releaseNotes when absent or empty', async () => {
    const { autoUpdater, publishedOffers } = createHarness()

    autoUpdater.emit('update-available', {
      version: '1.4.315-custom.2',
      releaseNotes: [{ version: '1.4.315-custom.2', note: '- Added release notes' }]
    })
    await vi.waitFor(() => {
      expect(publishedOffers).toHaveLength(1)
    })

    expect(publishedOffers[0]).toEqual({
      state: 'available',
      version: '1.4.315-custom.2',
      changelog: null,
      releaseNotes: '1.4.315-custom.2\n- Added release notes'
    })

    const secondHarness = createHarness()
    secondHarness.autoUpdater.emit('update-available', {
      version: '1.4.315-custom.3',
      releaseNotes: '   '
    })
    await vi.waitFor(() => {
      expect(secondHarness.publishedOffers).toHaveLength(1)
    })

    expect(secondHarness.publishedOffers[0]).toEqual({
      state: 'available',
      version: '1.4.315-custom.3',
      changelog: null
    })
    expect('releaseNotes' in secondHarness.publishedOffers[0]).toBe(false)
  })
})
