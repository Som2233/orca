import { describe, expect, it } from 'vitest'
import {
  MAIN_RELEASES_ATOM_FEED_URL,
  MAIN_RELEASES_BASE_URL,
  MAIN_RELEASES_DOWNLOAD_BASE_URL,
  MAIN_RELEASES_LATEST_DOWNLOAD_URL,
  MAIN_RELEASES_LATEST_URL,
  MAIN_RELEASE_DOWNLOAD_URL_PREFIX_RE,
  MAIN_RELEASE_REPO,
  MAIN_RELEASE_TAG_HREF_RE,
  MAIN_RELEASE_TAG_PATH_RE,
  WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_X64_UPDATE_CHANNEL,
  getReleaseNotesUrlForVersion,
  getReleaseRepoForChannel,
  getUpdateManifestNamesForPlatform,
  getVersionChannel,
  hasDedicatedReleaseRepo,
  hasInstallableArtifactForPlatform,
  isCustomReleaseVersion,
  isNonCustomPrereleaseVersion,
  isReleaseChannel,
  parseDevBuildStamp
} from './release-channel'

// The daily channel was retired; installs and settings from that era must degrade to the main release feed.
describe('retired daily release channel', () => {
  const legacyDailyVersion = '1.4.178-daily.202611281200'

  it('rejects a persisted daily override', () => {
    expect(isReleaseChannel('daily')).toBe(false)
    expect(isReleaseChannel('rc')).toBe(true)
  })

  it('routes an installed daily build to the main repo as a prerelease', () => {
    const channel = getVersionChannel(legacyDailyVersion)
    expect(channel).toBe('rc')
    expect(channel && hasDedicatedReleaseRepo(channel)).toBe(false)
    expect(parseDevBuildStamp(legacyDailyVersion)).toBeNull()
    expect(getReleaseRepoForChannel(channel ?? 'stable')).toBe(MAIN_RELEASE_REPO)
  })

  it('still classifies the remaining dev channels', () => {
    expect(getVersionChannel('1.4.178-hourly.202611281200')).toBe('hourly')
    expect(getVersionChannel('v1.4.178-adhoc.20261128120000')).toBe('adhoc')
  })
})

describe('Windows bridge update manifests', () => {
  it('routes Windows main-repo channels to stable*.yml while preserving dev channels, macOS, and Linux', () => {
    expect(WINDOWS_X64_UPDATE_CHANNEL).toBe('stable')
    expect(WINDOWS_ARM64_UPDATE_CHANNEL).toBe('stable-arm64')

    expect(getUpdateManifestNamesForPlatform('win32', 'x64')).toEqual(['stable.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'stable')).toEqual(['stable.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'rc')).toEqual(['stable.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'arm64')).toEqual(['stable-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'arm64', 'rc')).toEqual(['stable-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('win32')).toEqual(['stable.yml', 'stable-arm64.yml'])

    // Unsigned dev repos (orca-hourly / orca-adhoc) continue publishing latest.yml.
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'hourly')).toEqual(['latest.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'adhoc')).toEqual(['latest.yml'])

    expect(getUpdateManifestNamesForPlatform('darwin', 'arm64')).toEqual(['latest-mac.yml'])
    expect(getUpdateManifestNamesForPlatform('linux', 'x64')).toEqual(['latest-linux.yml'])
    expect(getUpdateManifestNamesForPlatform('linux', 'arm64')).toEqual(['latest-linux-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('linux')).toEqual([
      'latest-linux.yml',
      'latest-linux-arm64.yml'
    ])
  })

  it('accepts stable*.yml and pre-bridge latest*.yml for Windows main-repo installability and latest.yml for dev channels', () => {
    expect(hasInstallableArtifactForPlatform('win32', ['latest-mac.yml'], 'x64', 'stable')).toBe(
      false
    )
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'x64', 'stable')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['stable.yml'], 'x64', 'stable')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['stable.yml'], 'x64', 'rc')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'arm64', 'stable')).toBe(
      false
    )
    expect(
      hasInstallableArtifactForPlatform('win32', ['latest-arm64.yml'], 'arm64', 'stable')
    ).toBe(true)
    expect(
      hasInstallableArtifactForPlatform('win32', ['stable-arm64.yml'], 'arm64', 'stable')
    ).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'x64', 'hourly')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'x64', 'adhoc')).toBe(true)
  })
})

describe('custom release source centralization', () => {
  it('points all main release URLs and matchers to Som2233/orca', () => {
    expect(MAIN_RELEASE_REPO).toBe('Som2233/orca')
    expect(MAIN_RELEASES_BASE_URL).toBe('https://github.com/Som2233/orca/releases')
    expect(MAIN_RELEASES_LATEST_URL).toBe('https://github.com/Som2233/orca/releases/latest')
    expect(MAIN_RELEASES_LATEST_DOWNLOAD_URL).toBe(
      'https://github.com/Som2233/orca/releases/latest/download'
    )
    expect(MAIN_RELEASES_DOWNLOAD_BASE_URL).toBe(
      'https://github.com/Som2233/orca/releases/download'
    )
    expect(MAIN_RELEASES_ATOM_FEED_URL).toBe('https://github.com/Som2233/orca/releases.atom')
    expect(getReleaseNotesUrlForVersion('1.4.315-custom.1')).toBe(
      'https://github.com/Som2233/orca/releases/tag/v1.4.315-custom.1'
    )
    expect(getReleaseNotesUrlForVersion(null)).toBe('https://github.com/Som2233/orca/releases')

    expect(
      '<link href="https://github.com/Som2233/orca/releases/tag/v1.4.315-custom.1"/>'.match(
        MAIN_RELEASE_TAG_HREF_RE
      )?.[1]
    ).toBe('v1.4.315-custom.1')
    expect(
      '<link href="https://github.com/stablyai/orca/releases/tag/v1.4.315"/>'.match(
        MAIN_RELEASE_TAG_HREF_RE
      )
    ).toBeNull()
    expect(
      '/Som2233/orca/releases/tag/v1.4.315-custom.2'.match(MAIN_RELEASE_TAG_PATH_RE)?.[1]
    ).toBe('v1.4.315-custom.2')
    expect('/stablyai/orca/releases/tag/v1.4.315'.match(MAIN_RELEASE_TAG_PATH_RE)).toBeNull()
    expect(
      MAIN_RELEASE_DOWNLOAD_URL_PREFIX_RE.test(
        'https://github.com/Som2233/orca/releases/download/v1.4.315-custom.1/orca-windows-setup.exe'
      )
    ).toBe(true)
    expect(
      MAIN_RELEASE_DOWNLOAD_URL_PREFIX_RE.test(
        'https://github.com/stablyai/orca/releases/download/v1.4.315/orca-windows-setup.exe'
      )
    ).toBe(false)
  })

  it('recognizes only strict -custom.<n> versions without leading zeros as stable custom releases', () => {
    for (const valid of ['1.4.315-custom.1', 'v1.4.315-custom.10', '0.0.1-custom.1']) {
      expect(isCustomReleaseVersion(valid)).toBe(true)
      expect(isNonCustomPrereleaseVersion(valid)).toBe(false)
      expect(getVersionChannel(valid)).toBe('stable')
    }

    expect(isCustomReleaseVersion('1.4.315')).toBe(false)
    expect(isNonCustomPrereleaseVersion('1.4.315')).toBe(false)
    expect(getVersionChannel('1.4.315')).toBe('stable')

    for (const rejected of [
      '1.4.315-rc.1',
      '1.4.315-alpha.1',
      '1.4.315-beta.1',
      '1.4.315-hourly.202612110100',
      '1.4.315-adhoc.20261211010000',
      '1.4.315-custom.0',
      '1.4.315-custom.01',
      '01.4.315-custom.1',
      '1.04.315-custom.1',
      '1.4.0315-custom.1',
      '1.4.315-custom.1-rc.1'
    ]) {
      expect(isCustomReleaseVersion(rejected)).toBe(false)
      expect(isNonCustomPrereleaseVersion(rejected)).toBe(true)
    }

    expect(isCustomReleaseVersion('1.4.315+custom.1')).toBe(false)
  })
})
