import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import YAML from 'yaml'
import {
  assertValidCustomReleaseVersion,
  assertValidTargetRef,
  assertVersionGreaterThanBaseline,
  buildDefaultCustomReleaseNotes,
  buildGhReleaseCreateArgs,
  compareSemver,
  isValidCustomReleaseVersion,
  normalizeCustomReleaseNotes,
  parseArgs,
  parseWindowsUpdateManifest,
  prepareAndVerifyCustomWinAssets,
  resolveCustomReleaseNotes
} from './custom-win-publish.mjs'

const require = createRequire(import.meta.url)
const { parseUpdateInfo } = require('electron-updater/out/providers/Provider.js')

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
  fileSha512 = sha512,
  releaseDate = '2026-12-20T00:00:00.000Z'
} = {}) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${fileUrl}`,
    `    sha512: ${fileSha512}`,
    `    size: ${INSTALLER_BYTES.length}`,
    `path: ${path}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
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
      firstFileSha512: INSTALLER_SHA512,
      releaseDate: '2026-12-20T00:00:00.000Z'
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

  it('writes default releaseNotes to latest.yml and stable.yml identically and verifies all 4 assets', () => {
    const distDir = createTempDistDir({
      'latest.yml': makeLatestYml(),
      'orca-windows-setup.exe': INSTALLER_BYTES,
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
    })

    const result = prepareAndVerifyCustomWinAssets({
      distDir,
      expectedVersion: '1.4.315-custom.1'
    })

    const expectedDefaultNotes = buildDefaultCustomReleaseNotes({
      version: '1.4.315-custom.1',
      repo: 'Som2233/orca'
    })
    expect(result.tag).toBe('v1.4.315-custom.1')
    expect(result.installerName).toBe('orca-windows-setup.exe')
    expect(result.sha512).toBe(INSTALLER_SHA512)
    expect(result.releaseNotes).toBe(expectedDefaultNotes)
    expect(result.releaseNotesSource).toBe('default')
    expect(result.assets.map((asset) => asset.name)).toEqual([
      'orca-windows-setup.exe',
      'orca-windows-setup.exe.blockmap',
      'latest.yml',
      'stable.yml'
    ])
    expect(result.assets.every((asset) => asset.size > 0)).toBe(true)

    const latestBytes = readFileSync(join(distDir, 'latest.yml'))
    const stableBytes = readFileSync(join(distDir, 'stable.yml'))
    expect(Buffer.compare(latestBytes, stableBytes)).toBe(0)

    const parsedYaml = YAML.parse(latestBytes.toString('utf8'))
    const parsedByElectronUpdater = parseUpdateInfo(
      stableBytes.toString('utf8'),
      'stable.yml',
      'https://github.com/Som2233/orca/releases/latest/download/stable.yml'
    )
    expect(parsedYaml).toMatchObject({
      version: '1.4.315-custom.1',
      path: 'orca-windows-setup.exe',
      sha512: INSTALLER_SHA512,
      releaseDate: '2026-12-20T00:00:00.000Z',
      releaseNotes: expectedDefaultNotes
    })
    expect(parsedYaml.files).toEqual([
      {
        url: 'orca-windows-setup.exe',
        sha512: INSTALLER_SHA512,
        size: INSTALLER_BYTES.length
      }
    ])
    expect(parsedByElectronUpdater.releaseNotes).toBe(expectedDefaultNotes)
    expect(normalizeCustomReleaseNotes(readFileSync(result.notesFilePath, 'utf8'))).toBe(
      expectedDefaultNotes
    )
  })

  it('round-trips multiline Chinese and Markdown releaseNotes losslessly through YAML and electron-updater', () => {
    const complexNotes = [
      '## 更新内容：Windows 自定义构建',
      '',
      '- 新增 **releaseNotes** 自动写入 `latest.yml` 与 `stable.yml`',
      '  - 支持缩进子项、冒号: 值、"双引号"、\'单引号\'',
      '  - 链接：https://github.com/Som2233/orca/releases/tag/v1.4.315-custom.2?tab=notes#top',
      '',
      '---',
      '',
      '  - 保留首行缩进与空行分隔'
    ].join('\n')
    const rawCrlfWithOuterBlanks = `\uFEFF\r\n  \r\n${complexNotes.replace(/\n/g, '\r\n')}  \r\n\r\n`

    const distDir = createTempDistDir({
      'latest.yml': makeLatestYml({ version: '1.4.315-custom.2' }),
      'orca-windows-setup.exe': INSTALLER_BYTES,
      'orca-windows-setup.exe.blockmap': 'blockmap-bytes',
      'input-notes.md': rawCrlfWithOuterBlanks
    })

    const result = prepareAndVerifyCustomWinAssets({
      distDir,
      expectedVersion: '1.4.315-custom.2',
      notesFile: join(distDir, 'input-notes.md')
    })

    expect(result.releaseNotes).toBe(complexNotes)
    expect(result.releaseNotesSource).toBe('notes-file')

    const latestBytes = readFileSync(join(distDir, 'latest.yml'))
    const stableBytes = readFileSync(join(distDir, 'stable.yml'))
    expect(Buffer.compare(latestBytes, stableBytes)).toBe(0)

    const parsedYaml = YAML.parse(latestBytes.toString('utf8'))
    const parsedByElectronUpdater = parseUpdateInfo(
      stableBytes.toString('utf8'),
      'stable.yml',
      'https://github.com/Som2233/orca/releases/latest/download/stable.yml'
    )
    expect(parsedYaml.releaseNotes).toBe(complexNotes)
    expect(parsedByElectronUpdater.releaseNotes).toBe(complexNotes)
    expect(readFileSync(result.notesFilePath, 'utf8')).toBe(`${complexNotes}\n`)

    // Re-running with new inline notes replaces releaseNotes cleanly without duplicate keys.
    const rerun = prepareAndVerifyCustomWinAssets({
      distDir,
      expectedVersion: '1.4.315-custom.2',
      notes: 'Updated inline notes'
    })
    expect(rerun.releaseNotes).toBe('Updated inline notes')
    expect(YAML.parse(readFileSync(join(distDir, 'latest.yml'), 'utf8')).releaseNotes).toBe(
      'Updated inline notes'
    )
    expect(
      Buffer.compare(
        readFileSync(join(distDir, 'latest.yml')),
        readFileSync(join(distDir, 'stable.yml'))
      )
    ).toBe(0)
  })

  it('replaces existing folded, quoted, or mid-file releaseNotes fields cleanly via YAML AST', () => {
    const existingVariants = [
      [
        'version: 1.4.315-custom.4',
        'files:',
        '  - url: orca-windows-setup.exe',
        `    sha512: ${INSTALLER_SHA512}`,
        `    size: ${INSTALLER_BYTES.length}`,
        'path: orca-windows-setup.exe',
        `sha512: ${INSTALLER_SHA512}`,
        'releaseNotes: >',
        '  folded previous notes',
        '  across multiple lines',
        "releaseDate: '2026-12-20T00:00:00.000Z'",
        ''
      ].join('\n'),
      [
        'version: 1.4.315-custom.4',
        'files:',
        '  - url: orca-windows-setup.exe',
        `    sha512: ${INSTALLER_SHA512}`,
        `    size: ${INSTALLER_BYTES.length}`,
        'path: orca-windows-setup.exe',
        `sha512: ${INSTALLER_SHA512}`,
        'releaseNotes: "quoted\\nold notes"',
        "releaseDate: '2026-12-20T00:00:00.000Z'",
        ''
      ].join('\n'),
      [
        'version: 1.4.315-custom.4',
        'files:',
        '  - url: orca-windows-setup.exe',
        `    sha512: ${INSTALLER_SHA512}`,
        `    size: ${INSTALLER_BYTES.length}`,
        'path: orca-windows-setup.exe',
        `sha512: ${INSTALLER_SHA512}`,
        "releaseNotes: 'single-quoted old notes'",
        "releaseDate: '2026-12-20T00:00:00.000Z'",
        ''
      ].join('\n')
    ]

    const replacementNotes = '## 新版本\n\n- 替换已有 releaseNotes 字段\n  - 保留其余清单字段'

    for (const initialManifest of existingVariants) {
      const distDir = createTempDistDir({
        'latest.yml': initialManifest,
        'orca-windows-setup.exe': INSTALLER_BYTES,
        'orca-windows-setup.exe.blockmap': 'blockmap-bytes'
      })

      const result = prepareAndVerifyCustomWinAssets({
        distDir,
        expectedVersion: '1.4.315-custom.4',
        notes: replacementNotes
      })

      const latestBytes = readFileSync(join(distDir, 'latest.yml'))
      const stableBytes = readFileSync(join(distDir, 'stable.yml'))
      expect(Buffer.compare(latestBytes, stableBytes)).toBe(0)

      const parsedYaml = YAML.parse(latestBytes.toString('utf8'))
      const parsedByElectronUpdater = parseUpdateInfo(
        stableBytes.toString('utf8'),
        'stable.yml',
        'https://github.com/Som2233/orca/releases/latest/download/stable.yml'
      )

      expect(result.releaseNotes).toBe(replacementNotes)
      expect(parsedYaml).toMatchObject({
        version: '1.4.315-custom.4',
        path: 'orca-windows-setup.exe',
        sha512: INSTALLER_SHA512,
        releaseDate: '2026-12-20T00:00:00.000Z',
        releaseNotes: replacementNotes
      })
      expect(parsedByElectronUpdater.releaseNotes).toBe(replacementNotes)
      expect(parsedByElectronUpdater.releaseDate).toBe('2026-12-20T00:00:00.000Z')
    }
  })

  it('enforces --notes-file > --notes > default fallback precedence and rejects invalid notes inputs', () => {
    const dir = createTempDistDir({
      'release.md': '\r\nFrom file\r\n- bullet\r\n',
      'empty.md': '   \r\n  '
    })

    expect(
      resolveCustomReleaseNotes({
        version: '1.4.315-custom.1',
        repo: 'Som2233/orca',
        notesFile: join(dir, 'release.md'),
        notes: 'From inline'
      })
    ).toEqual({
      releaseNotes: 'From file\n- bullet',
      source: 'notes-file'
    })

    expect(
      resolveCustomReleaseNotes({
        version: '1.4.315-custom.1',
        repo: 'Som2233/orca',
        notes: '\r\nFrom inline\r\n'
      })
    ).toEqual({
      releaseNotes: 'From inline',
      source: 'notes'
    })

    expect(
      resolveCustomReleaseNotes({
        version: '1.4.315-custom.1',
        repo: 'Som2233/orca'
      })
    ).toEqual({
      releaseNotes: '## Orca v1.4.315-custom.1\n\n- Custom Windows release for Som2233/orca.',
      source: 'default'
    })

    expect(() =>
      resolveCustomReleaseNotes({
        version: '1.4.315-custom.1',
        repo: 'Som2233/orca',
        notesFile: join(dir, 'missing.md')
      })
    ).toThrow(/does not exist/)

    expect(() =>
      resolveCustomReleaseNotes({
        version: '1.4.315-custom.1',
        repo: 'Som2233/orca',
        notesFile: join(dir, 'empty.md')
      })
    ).toThrow(/empty/)

    expect(() =>
      resolveCustomReleaseNotes({
        version: '1.4.315-custom.1',
        repo: 'Som2233/orca',
        notes: '   \n\t  '
      })
    ).toThrow(/Invalid --notes/)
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

  it('defaults to --dry-run, parses notes flags, validates --target, and builds --latest --notes-file gh args', () => {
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
      'refs/heads/custom_1.0-a',
      '--notes-file',
      'notes.md',
      '--notes=fallback inline'
    ])
    expect(publishParsed).toEqual({
      version: '1.4.315-custom.3',
      dryRun: false,
      publish: true,
      skipBuild: true,
      distDir: 'out-dist',
      repo: 'Som2233/orca',
      target: 'refs/heads/custom_1.0-a',
      notesFile: 'notes.md',
      notes: 'fallback inline'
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
    expect(() => parseArgs(['--version', '1.4.315-custom.1', '--notes-file', '  '])).toThrow(
      /Invalid --notes-file/
    )

    const ghArgs = buildGhReleaseCreateArgs({
      version: '1.4.315-custom.3',
      repo: 'Som2233/orca',
      target: 'deadbeef',
      assetPaths: ['a.exe', 'a.exe.blockmap', 'latest.yml', 'stable.yml'],
      notesFilePath: 'dist/release-notes.md'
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
      '--notes-file',
      'dist/release-notes.md',
      '--target',
      'deadbeef'
    ])
    expect(ghArgs).toContain('--latest')
    expect(ghArgs).toContain('--notes-file')
    expect(ghArgs).not.toContain('--generate-notes')
    expect(ghArgs).not.toContain('--prerelease')
  })
})
