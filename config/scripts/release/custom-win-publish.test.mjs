import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertValidCustomReleaseVersion,
  buildGhReleaseCreateArgs,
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

const VALID_LATEST_YML = [
  'version: 1.4.315-custom.1',
  'files:',
  '  - url: orca-windows-setup.exe',
  '    sha512: abc123sha512==',
  '    size: 42',
  'path: orca-windows-setup.exe',
  'sha512: abc123sha512==',
  "releaseDate: '2026-12-20T00:00:00.000Z'",
  ''
].join('\n')

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('custom-win-publish', () => {
  it('validates strict custom SemVer versions', () => {
    expect(isValidCustomReleaseVersion('1.4.315-custom.1')).toBe(true)
    expect(isValidCustomReleaseVersion('1.4.315-custom.12')).toBe(true)
    expect(assertValidCustomReleaseVersion('1.4.315-custom.1')).toBe('1.4.315-custom.1')

    for (const invalid of [
      '',
      '1.4.315',
      'v1.4.315-custom.1',
      '1.4.315+custom.1',
      '1.4.315.1',
      '1.4.315-rc.1',
      '1.4.315-custom.',
      '1.4.315-custom.abc',
      '1.4.315-custom.1-rc.1'
    ]) {
      expect(isValidCustomReleaseVersion(invalid)).toBe(false)
      expect(() => assertValidCustomReleaseVersion(invalid)).toThrow(
        /Invalid custom release version/
      )
    }
  })

  it('parses latest.yml scalar fields and rejects malformed manifests', () => {
    expect(parseWindowsUpdateManifest(VALID_LATEST_YML)).toEqual({
      version: '1.4.315-custom.1',
      path: 'orca-windows-setup.exe',
      sha512: 'abc123sha512=='
    })

    const quotedCrlf = [
      "\uFEFFversion: '1.4.315-custom.2'",
      'path: "orca-windows-setup.exe"',
      "sha512: 'xyz789=='"
    ].join('\r\n')
    expect(parseWindowsUpdateManifest(quotedCrlf)).toEqual({
      version: '1.4.315-custom.2',
      path: 'orca-windows-setup.exe',
      sha512: 'xyz789=='
    })

    expect(() => parseWindowsUpdateManifest('')).toThrow(/empty/)
    expect(() => parseWindowsUpdateManifest('version: 1.4.315-custom.1\npath: a.exe\n')).toThrow(
      /missing top-level "sha512"/
    )
  })

  it('copies latest.yml to stable.yml and verifies all 4 non-empty assets', () => {
    const distDir = createTempDistDir({
      'latest.yml': VALID_LATEST_YML,
      'orca-windows-setup.exe': 'installer-bytes',
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })

    const result = prepareAndVerifyCustomWinAssets({
      distDir,
      expectedVersion: '1.4.315-custom.1'
    })

    expect(result.tag).toBe('v1.4.315-custom.1')
    expect(result.installerName).toBe('orca-windows-setup.exe')
    expect(result.assets.map((asset) => asset.name)).toEqual([
      'orca-windows-setup.exe',
      'orca-windows-setup.exe.blockmap',
      'latest.yml',
      'stable.yml'
    ])
    expect(result.assets.every((asset) => asset.size > 0)).toBe(true)
    expect(readFileSync(join(distDir, 'stable.yml'), 'utf8')).toBe(VALID_LATEST_YML)
  })

  it('fails asset verification on missing, empty, mismatched, or unsafe manifest entries', () => {
    const missingBlockmap = createTempDistDir({
      'latest.yml': VALID_LATEST_YML,
      'orca-windows-setup.exe': 'installer-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: missingBlockmap,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/Missing required release asset.*blockmap/)

    const emptyInstaller = createTempDistDir({
      'latest.yml': VALID_LATEST_YML,
      'orca-windows-setup.exe': '',
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: emptyInstaller,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/non-empty file/)

    const wrongVersion = createTempDistDir({
      'latest.yml': VALID_LATEST_YML,
      'orca-windows-setup.exe': 'installer-bytes',
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: wrongVersion,
        expectedVersion: '1.4.315-custom.2'
      })
    ).toThrow(/version mismatch/)

    const traversalPath = createTempDistDir({
      'latest.yml': VALID_LATEST_YML.replaceAll(
        'orca-windows-setup.exe',
        '../orca-windows-setup.exe'
      ),
      'orca-windows-setup.exe': 'installer-bytes',
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })
    expect(() =>
      prepareAndVerifyCustomWinAssets({
        distDir: traversalPath,
        expectedVersion: '1.4.315-custom.1'
      })
    ).toThrow(/Invalid installer filename/)
  })

  it('defaults to --dry-run, supports --publish, and builds non-prerelease gh release create args', () => {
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
      'deadbeef'
    ])
    expect(publishParsed).toEqual({
      version: '1.4.315-custom.3',
      dryRun: false,
      publish: true,
      skipBuild: true,
      distDir: 'out-dist',
      repo: 'Som2233/orca',
      target: 'deadbeef'
    })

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
      '--generate-notes',
      '--target',
      'deadbeef'
    ])
    expect(ghArgs).not.toContain('--prerelease')
  })
})
