import { describe, expect, it } from 'vitest'
import {
  getReleaseNotesUrlForVersion,
  getReleaseRepoForChannel,
  getVersionChannel,
  isCustomReleaseVersion,
  isNonCustomPrereleaseVersion,
  MAIN_RELEASE_DOWNLOAD_URL_PREFIX_RE,
  MAIN_RELEASE_REPO,
  MAIN_RELEASE_TAG_HREF_RE,
  MAIN_RELEASE_TAG_PATH_RE,
  MAIN_RELEASES_ATOM_FEED_URL,
  MAIN_RELEASES_BASE_URL,
  MAIN_RELEASES_DOWNLOAD_BASE_URL,
  MAIN_RELEASES_LATEST_DOWNLOAD_URL,
  MAIN_RELEASES_LATEST_URL,
  publishesServerBuild
} from './release-channel'

describe('custom release channel & version gating', () => {
  it('points main release repository constants and matchers at Som2233/orca', () => {
    expect(MAIN_RELEASE_REPO).toBe('Som2233/orca')
    expect(getReleaseRepoForChannel('stable')).toBe('Som2233/orca')
    expect(getReleaseRepoForChannel('rc')).toBe('Som2233/orca')
    expect(MAIN_RELEASES_BASE_URL).toBe('https://github.com/Som2233/orca/releases')
    expect(MAIN_RELEASES_LATEST_URL).toBe('https://github.com/Som2233/orca/releases/latest')
    expect(MAIN_RELEASES_LATEST_DOWNLOAD_URL).toBe(
      'https://github.com/Som2233/orca/releases/latest/download'
    )
    expect(MAIN_RELEASES_DOWNLOAD_BASE_URL).toBe(
      'https://github.com/Som2233/orca/releases/download'
    )
    expect(MAIN_RELEASES_ATOM_FEED_URL).toBe('https://github.com/Som2233/orca/releases.atom')
    expect(getReleaseNotesUrlForVersion('1.4.323-custom.1')).toBe(
      'https://github.com/Som2233/orca/releases/tag/v1.4.323-custom.1'
    )
    expect(
      'href="https://github.com/Som2233/orca/releases/tag/v1.4.323-custom.1"'.match(
        MAIN_RELEASE_TAG_HREF_RE
      )?.[1]
    ).toBe('v1.4.323-custom.1')
    expect(
      'href="https://github.com/stablyai/orca/releases/tag/v1.4.323"'.match(
        MAIN_RELEASE_TAG_HREF_RE
      )
    ).toBeNull()
    expect(
      '/Som2233/orca/releases/tag/v1.4.323-custom.2'.match(MAIN_RELEASE_TAG_PATH_RE)?.[1]
    ).toBe('v1.4.323-custom.2')
    expect('/stablyai/orca/releases/tag/v1.4.323'.match(MAIN_RELEASE_TAG_PATH_RE)).toBeNull()
    expect(
      MAIN_RELEASE_DOWNLOAD_URL_PREFIX_RE.test(
        'https://github.com/Som2233/orca/releases/download/v1.4.323-custom.1/orca-windows-setup.exe'
      )
    ).toBe(true)
    expect(
      MAIN_RELEASE_DOWNLOAD_URL_PREFIX_RE.test(
        'https://github.com/stablyai/orca/releases/download/v1.4.323/orca-windows-setup.exe'
      )
    ).toBe(false)
  })

  it('recognizes only strict -custom.<n> versions without leading zeros as stable custom releases', () => {
    for (const valid of ['1.4.323-custom.1', 'v1.4.323-custom.10', '0.0.1-custom.1']) {
      expect(isCustomReleaseVersion(valid)).toBe(true)
      expect(isNonCustomPrereleaseVersion(valid)).toBe(false)
      expect(getVersionChannel(valid)).toBe('stable')
      expect(publishesServerBuild(valid)).toBe(true)
    }

    expect(isCustomReleaseVersion('1.4.323')).toBe(false)
    expect(isNonCustomPrereleaseVersion('1.4.323')).toBe(false)
    expect(getVersionChannel('1.4.323')).toBe('stable')
    expect(publishesServerBuild('1.4.323')).toBe(true)
    expect(publishesServerBuild('1.4.323-hourly.202612261200')).toBe(false)
    expect(publishesServerBuild('1.4.323-adhoc.20261226120000')).toBe(false)

    for (const rejected of [
      '1.4.323-rc.1',
      '1.4.323-alpha.1',
      '1.4.323-beta.1',
      '1.4.323-hourly.202612110100',
      '1.4.323-adhoc.20261211010000',
      '1.4.323-custom.0',
      '1.4.323-custom.01',
      '01.4.323-custom.1',
      '1.04.323-custom.1',
      '1.4.0323-custom.1',
      '1.4.323-custom.1-rc.1'
    ]) {
      expect(isCustomReleaseVersion(rejected)).toBe(false)
      expect(isNonCustomPrereleaseVersion(rejected)).toBe(true)
    }

    expect(isCustomReleaseVersion('1.4.323+custom.1')).toBe(false)
  })
})
