import { beforeEach, describe, expect, it, vi } from 'vitest'

const { setFeedURLMock, verifySignatureStub, getAutoUpdaterMock } = vi.hoisted(() => {
  const setFeedURLMock = vi.fn()
  const verifySignatureStub = vi.fn()
  const fakeAutoUpdater = {
    autoDownload: true,
    allowDowngrade: true,
    disableDifferentialDownload: true,
    autoInstallOnAppQuit: true,
    autoRunAppAfterInstall: false,
    logger: null,
    on: vi.fn(),
    setFeedURL: setFeedURLMock,
    verifyUpdateCodeSignature: verifySignatureStub
  }
  return {
    setFeedURLMock,
    verifySignatureStub,
    getAutoUpdaterMock: vi.fn(() => fakeAutoUpdater)
  }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.4.315-custom.1'
  }
}))
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: getAutoUpdaterMock
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: vi.fn()
}))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => null
}))
vi.mock('../linux-package/linux-package-install-diagnostic', () => ({
  createUpdaterDiagnosticLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))
vi.mock('../updater-events', () => ({
  registerAutoUpdaterHandlers: vi.fn()
}))
vi.mock('../serve-update-handoff', () => ({
  getServeUpdateHandoffFailure: () => null
}))

import { UpdaterSetup } from './updater-setup'

describe('UpdaterSetup initial feed configuration', () => {
  beforeEach(() => {
    setFeedURLMock.mockClear()
    verifySignatureStub.mockClear()
  })

  it('points initial release feed at Som2233/orca without overriding verifyUpdateCodeSignature', () => {
    const updater = new UpdaterSetup()
    vi.spyOn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spies on private monitor helper in unit test without starting background timers.
      updater as unknown as { startAutomaticUpdateMonitors: () => void },
      'startAutomaticUpdateMonitors'
    ).mockImplementation(() => {})

    updater.setupAutoUpdater(null)

    expect(setFeedURLMock).toHaveBeenCalledTimes(1)
    expect(setFeedURLMock).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'generic',
        url: 'https://github.com/Som2233/orca/releases/latest/download',
        useMultipleRangeRequest: false
      })
    )
    expect(getAutoUpdaterMock().verifyUpdateCodeSignature).toBe(verifySignatureStub)
  })
})
