import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertValidCustomReleaseVersion,
  assertValidTargetRef,
  assertVersionGreaterThanBaseline,
  buildGhReleaseCreateArgs,
  compareSemver,
  isValidCustomReleaseVersion,
  parseArgs,
  parseWindowsUpdateManifest,
  prepareAndVerifyCustomWinAssets
} from './custom-win-publish.mjs'

const tempDirs = []

function createTempDistDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-custom-win-publish-'))
  tempDirs.push(dir)
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content)
  }
  return dir
}

const INSTALLER_BYTES = 'installer-bytes-v1'
const INSTALLER_SHA512 = createHash('sha512').update(INSTALLER_BYTES).digest('base64')

function makeLatestYml({
  version = '1.4.315-custom.1',
  path = 'orca-windows-setup.exe',
  fileUrl = path,
  sha512 = INSTALLER_SHA512,
  fileSha512 = sha512
} = {}) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${fileUrl}`,
    `    sha512: ${fileSha512}`,
    `    size: ${INSTALLER_BYTES.length}`,
    `path: ${path}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-20T00:00:00.000Z'",
    ''
  ].join('\n')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('custom-win-publish', () => {
  it('validates strict custom SemVer versions and rejects leading zeros or zero counter', () => {
    for (const valid of ['1.4.315-custom.1', '1.4.315-custom.10', '0.0.1-custom.1']) {
      expect(isValidCustomReleaseVersion(valid)).toBe(true)
      expect(assertValidCustomReleaseVersion(valid)).toBe(valid)
    }

    for (const invalid of [
      '',
      '1.4.315',
      'v1.4.315-custom.1',
      '1.4.315+custom.1',
      '1.4.315.1',
      '1.4.315-rc.1',
      '1.4.315-custom.',
      '1.4.315-custom.0',
      '1.4.315-custom.01',
      '01.4.315-custom.1',
      '1.04.315-custom.1',
      '1.4.0315-custom.1',
      '1.4.315-custom.abc',
      '1.4.315-custom.1-rc.1'
    ]) {
      expect(isValidCustomReleaseVersion(invalid)).toBe(false)
      expect(() => assertValidCustomReleaseVersion(invalid)).toThrow(
        /Invalid custom release version/
      )
    }
  })

  it('allows same-or-higher core against official baseline and enforces strict ordering on prerelease baselines', () => {
    expect(compareSemver('1.4.323-custom.1', '1.4.323')).toBeLessThan(0)
    expect(compareSemver('1.4.214-custom.1', '1.4.214')).toBeLessThan(0)
    expect(compareSemver('1.4.213-custom.9', '1.4.214')).toBeLessThan(0)
    expect(compareSemver('1.4.215-custom.1', '1.4.214')).toBeGreaterThan(0)
    expect(compareSemver('1.4.315-custom.10', '1.4.315-custom.2')).toBeGreaterThan(0)
    expect(compareSemver('1.4.323-custom.1', '1.4.315-custom.10')).toBeGreaterThan(0)
    expect(compareSemver('1.4.323-custom.2', '1.4.323-custom.1')).toBeGreaterThan(0)

    // Same-base official release core -> PASS
    expect(assertVersionGreaterThanBaseline('1.4.323-custom.1', '1.4.323')).toBe('1.4.323-custom.1')
    expect(assertVersionGreaterThanBaseline('1.4.214-custom.1', '1.4.214')).toBe('1.4.214-custom.1')

    // Lower core than official baseline -> REJECT
    expect(() => assertVersionGreaterThanBaseline('1.4.322-custom.9', '1.4.323')).toThrow(
      /must have major\.minor\.patch >= baseline/
    )
    expect(() => assertVersionGreaterThanBaseline('1.4.213-custom.9', '1.4.214')).toThrow(
      /must have major\.minor\.patch >= baseline/
    )

    // Higher core than official baseline -> PASS
    expect(assertVersionGreaterThanBaseline('1.4.324-custom.1', '1.4.323')).toBe('1.4.324-custom.1')
    expect(assertVersionGreaterThanBaseline('1.4.215-custom.1', '1.4.214')).toBe('1.4.215-custom.1')
    expect(assertVersionGreaterThanBaseline('1.4.315-custom.1', '1.4.214')).toBe('1.4.315-custom.1')
    expect(assertVersionGreaterThanBaseline('1.5.0-custom.1', '1.4.214')).toBe('1.5.0-custom.1')

    // Prerelease / custom-on-custom baseline -> strict SemVer ordering
    expect(() => assertVersionGreaterThanBaseline('1.4.323-custom.1', '1.4.323-custom.1')).toThrow(
      /must be strictly greater than prerelease baseline/
    )
    expect(() => assertVersionGreaterThanBaseline('1.4.323-custom.1', '1.4.323-custom.2')).toThrow(
      /must be strictly greater than prerelease baseline/
    )
    expect(assertVersionGreaterThanBaseline('1.4.323-custom.2', '1.4.323-custom.1')).toBe(
      '1.4.323-custom.2'
    )
    expect(() => assertVersionGreaterThanBaseline('1.4.323-custom.1', '1.4.323-rc.1')).toThrow(
      /must be strictly greater than prerelease baseline/
    )
    expect(assertVersionGreaterThanBaseline('1.4.324-custom.1', '1.4.323-rc.1')).toBe(
      '1.4.324-custom.1'
    )
  })

  it('parses latest.yml fields including files[0] consistency and rejects malformed manifests', () => {
    expect(parseWindowsUpdateManifest(makeLatestYml())).toEqual({
      version: '1.4.315-custom.1',
      path: 'orca-windows-setup.exe',
      sha512: INSTALLER_SHA512,
      firstFileUrl: 'orca-windows-setup.exe',
      firstFileSha512: INSTALLER_SHA512
    })

    const quotedCrlf = [
      "\uFEFFversion: '1.4.315-custom.2'",
      'files:',
      '  - url: "orca-windows-setup.exe"',
      "    sha512: 'xyz789=='",
      'path: "orca-windows-setup.exe"',
      "sha512: 'xyz789=='"
    ].join('\r\n')
    expect(parseWindowsUpdateManifest(quotedCrlf)).toEqual({
      version: '1.4.315-custom.2',
      path: 'orca-windows-setup.exe',
      sha512: 'xyz789==',
      firstFileUrl: 'orca-windows-setup.exe',
      firstFileSha512: 'xyz789=='
    })

    expect(() => parseWindowsUpdateManifest('')).toThrow(/empty/)
    expect(() => parseWindowsUpdateManifest('version: 1.4.315-custom.1\npath: a.exe\n')).toThrow(
      /missing top-level "sha512"/
    )
    expect(() =>
      parseWindowsUpdateManifest(
        makeLatestYml({ path: 'orca-windows-setup.exe', fileUrl: 'other-installer.exe' })
      )
    ).toThrow(/files\[0\]\.url mismatch/)
    expect(() =>
      parseWindowsUpdateManifest(
        makeLatestYml({ sha512: INSTALLER_SHA512, fileSha512: 'differentSha512==' })
      )
    ).toThrow(/files\[0\]\.sha512 does not match/)
  })

  it('copies latest.yml to stable.yml and verifies all 4 assets plus real installer SHA-512', () => {
    const latestYml = makeLatestYml()
    const distDir = createTempDistDir({
      'latest.yml': latestYml,
      'orca-windows-setup.exe': INSTALLER_BYTES,
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })

    const result = prepareAndVerifyCustomWinAssets({
      distDir,
      expectedVersion: '1.4.315-custom.1'
    })

    expect(result.tag).toBe('v1.4.315-custom.1')
    expect(result.installerName).toBe('orca-windows-setup.exe')
    expect(result.sha512).toBe(INSTALLER_SHA512)
    expect(result.assets.map((asset) => asset.name)).toEqual([
      'orca-windows-setup.exe',
      'orca-windows-setup.exe.blockmap',
      'latest.yml',
      'stable.yml'
    ])
    expect(result.assets.every((asset) => asset.size > 0)).toBe(true)
    expect(readFileSync(join(distDir, 'stable.yml'), 'utf8')).toBe(latestYml)
  })

  it('fails asset verification on missing, empty, mismatched, tampered, whitespace, or traversal entries', () => {
    const missingBlockmap = createTempDistDir({
      'latest.yml': makeLatestYml(),
      'orca-windows-setup.exe': INSTALLER_BYTES
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: missingBlockmap,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/Missing required release asset.*blockmap/)

    const emptyInstaller = createTempDistDir({
      'latest.yml': makeLatestYml(),
      'orca-windows-setup.exe': '',
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: emptyInstaller,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/non-empty file/)

    const tamperedInstaller = createTempDistDir({
      'latest.yml': makeLatestYml(),
      'orca-windows-setup.exe': 'tampered-installer-bytes',
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: tamperedInstaller,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/Installer SHA-512 mismatch/)

    const wrongVersion = createTempDistDir({
      'latest.yml': makeLatestYml(),
      'orca-windows-setup.exe': INSTALLER_BYTES,
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: wrongVersion,
        expectedVersion: '1.4.315-custom.2'
      })
    ).toThrow(/version mismatch/)

    const whitespaceName = createTempDistDir({
      'latest.yml': makeLatestYml({ path: 'orca windows setup.exe' }),
      'orca windows setup.exe': INSTALLER_BYTES,
      'orca windows setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: whitespaceName,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/Invalid installer filename/)

    const traversalPath = createTempDistDir({
      'latest.yml': makeLatestYml({ path: '../orca-windows-setup.exe' }),
      'orca-windows-setup.exe': INSTALLER_BYTES,
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: traversalPath,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/Invalid installer filename/)
  })

  it('defaults to --dry-run, validates --target, and builds --latest non-prerelease gh args', () => {
    const defaultParsed = parseArgs(['--version', '1.4.315-custom.1'])
    expect(defaultParsed).toEqual({
      version: '1.4.315-custom.1',
      dryRun: true,
      publish: false,
      skipBuild: false,
      distDir: 'dist',
      repo: 'Som2233/orca'
    })

    const publishParsed = parseArgs([
      '--version=1.4.315-custom.3',
      '--publish',
      '--skip-build',
      '--dist-dir',
      'out-dist',
      '--repo',
      'Som2233/orca',
      '--target',
      'refs/heads/custom_1.0-a'
    ])
    expect(publishParsed).toEqual({
      version: '1.4.315-custom.3',
      dryRun: false,
      publish: true,
      skipBuild: true,
      distDir: 'out-dist',
      repo: 'Som2233/orca',
      target: 'refs/heads/custom_1.0-a'
    })

    for (const validTarget of ['deadbeef', 'custom', 'refs/heads/custom', 'feat/custom_1.0']) {
      expect(assertValidTargetRef(validTarget)).toBe(validTarget)
    }
    for (const invalidTarget of ['--prerelease', '-x', '', 'main;rm', 'branch name']) {
      expect(() => assertValidTargetRef(invalidTarget)).toThrow(/Invalid --target/)
      expect(() => parseArgs(['--version', '1.4.315-custom.1', '--target', invalidTarget])).toThrow(
        /Invalid --target/
      )
    }

    expect(() => parseArgs(['--version', '1.4.315-custom.1', '--dry-run', '--publish'])).toThrow(
      /Cannot combine --dry-run and --publish/
    )

    const ghArgs = buildGhReleaseCreateArgs({
      version: '1.4.315-custom.3',
      repo: 'Som2233/orca',
      target: 'deadbeef',
      assetPaths: ['a.exe', 'a.exe.blockmap', 'latest.yml', 'stable.yml']
    })
    expect(ghArgs).toEqual([
      'release',
      'create',
      'v1.4.315-custom.3',
      'a.exe',
      'a.exe.blockmap',
      'latest.yml',
      'stable.yml',
      '--repo',
      'Som2233/orca',
      '--title',
      'Orca v1.4.315-custom.3',
      '--latest',
      '--generate-notes',
      '--target',
      'deadbeef'
    ])
    expect(ghArgs).toContain('--latest')
    expect(ghArgs).not.toContain('--prerelease')
  })
})
