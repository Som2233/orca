#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import YAML from 'yaml'
import { resolvePnpmCliInvocation } from '../tool-invocation/pnpm-cli-invocation.mjs'
import {
  buildDefaultCustomReleaseNotes,
  formatYamlReleaseNotesField,
  normalizeCustomReleaseNotes,
  resolveCustomReleaseNotes,
  upsertReleaseNotesInManifest
} from './custom-win-release-notes.mjs'

export {
  buildDefaultCustomReleaseNotes,
  formatYamlReleaseNotesField,
  normalizeCustomReleaseNotes,
  resolveCustomReleaseNotes,
  upsertReleaseNotesInManifest
}

export const CUSTOM_RELEASE_VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-custom\.[1-9]\d*$/
export const DEFAULT_CUSTOM_RELEASE_REPO = 'Som2233/orca'
export const DEFAULT_DIST_DIR = 'dist'
export const DEFAULT_PACKAGE_JSON_PATH = resolve(import.meta.dirname, '../../../package.json')
const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const TARGET_REF_RE = /^[0-9A-Za-z._/-]+$/
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function isValidCustomReleaseVersion(version) {
  return typeof version === 'string' && CUSTOM_RELEASE_VERSION_RE.test(version.trim())
}

export function assertValidCustomReleaseVersion(version) {
  if (typeof version !== 'string' || !CUSTOM_RELEASE_VERSION_RE.test(version.trim())) {
    throw new Error(
      `Invalid custom release version "${String(version ?? '')}"; expected <major>.<minor>.<patch>-custom.<n> without leading zeros`
    )
  }
  return version.trim()
}

export function parseSemver(version) {
  if (typeof version !== 'string') {
    throw new Error(`Invalid SemVer "${String(version ?? '')}"`)
  }
  const match = SEMVER_RE.exec(version.trim())
  if (!match) {
    throw new Error(`Invalid SemVer "${version}"`)
  }
  return {
    major: BigInt(match[1]),
    minor: BigInt(match[2]),
    patch: BigInt(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

function compareSemverIdentifier(left, right) {
  const leftNumeric = /^(0|[1-9]\d*)$/.test(left)
  const rightNumeric = /^(0|[1-9]\d*)$/.test(right)
  if (leftNumeric && rightNumeric) {
    const a = BigInt(left)
    const b = BigInt(right)
    return a < b ? -1 : a > b ? 1 : 0
  }
  if (leftNumeric) {
    return -1
  }
  if (rightNumeric) {
    return 1
  }
  return left < right ? -1 : left > right ? 1 : 0
}

function compareSemverCore(left, right) {
  for (const field of ['major', 'minor', 'patch']) {
    if (left[field] !== right[field]) {
      return left[field] < right[field] ? -1 : 1
    }
  }
  return 0
}

export function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  const coreCmp = compareSemverCore(a, b)
  if (coreCmp !== 0) {
    return coreCmp
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) {
    return 0
  }
  if (a.prerelease.length === 0) {
    return 1
  }
  if (b.prerelease.length === 0) {
    return -1
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftId = a.prerelease[index]
    const rightId = b.prerelease[index]
    if (leftId === undefined) {
      return -1
    }
    if (rightId === undefined) {
      return 1
    }
    const cmp = compareSemverIdentifier(leftId, rightId)
    if (cmp !== 0) {
      return cmp
    }
  }
  return 0
}

export function readBaselinePackageVersion(packageJsonPath = DEFAULT_PACKAGE_JSON_PATH) {
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error(`Missing version field in ${packageJsonPath}`)
  }
  return pkg.version.trim()
}

export function assertVersionGreaterThanBaseline(version, baselineVersion) {
  const validated = assertValidCustomReleaseVersion(version)
  const target = parseSemver(validated)
  const baseline = parseSemver(baselineVersion)
  if (baseline.prerelease.length === 0) {
    if (compareSemverCore(target, baseline) < 0) {
      throw new Error(
        `Custom release version "${validated}" must have major.minor.patch >= baseline package.json version "${baselineVersion}"`
      )
    }
    return validated
  }
  if (compareSemver(validated, baselineVersion) <= 0) {
    throw new Error(
      `Custom release version "${validated}" must be strictly greater than prerelease baseline package.json version "${baselineVersion}"`
    )
  }
  return validated
}

export function assertValidTargetRef(target) {
  if (typeof target !== 'string' || !TARGET_REF_RE.test(target) || target.startsWith('-')) {
    throw new Error(
      `Invalid --target "${String(target ?? '')}"; must match ^[0-9A-Za-z._/-]+$ and not start with "-"`
    )
  }
  return target
}

export function parseWindowsUpdateManifest(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim().length === 0) {
    throw new Error('Windows update manifest (latest.yml) is empty')
  }
  const normalizedText = manifestText.replace(/^\uFEFF/, '')
  let parsed
  try {
    parsed = YAML.parse(normalizedText)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Windows update manifest (latest.yml) is invalid YAML: ${detail}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Windows update manifest (latest.yml) must parse to a YAML mapping')
  }

  const version = typeof parsed.version === 'string' ? parsed.version.trim() : ''
  const manifestPath = typeof parsed.path === 'string' ? parsed.path.trim() : ''
  const sha512 = typeof parsed.sha512 === 'string' ? parsed.sha512.trim() : ''
  const firstEntry =
    Array.isArray(parsed.files) && parsed.files.length > 0 && typeof parsed.files[0] === 'object'
      ? parsed.files[0]
      : null
  const firstFileUrl = firstEntry && typeof firstEntry.url === 'string' ? firstEntry.url.trim() : ''
  const firstFileSha512 =
    firstEntry && typeof firstEntry.sha512 === 'string' ? firstEntry.sha512.trim() : ''
  const releaseDate = typeof parsed.releaseDate === 'string' ? parsed.releaseDate : undefined
  const releaseNotes = typeof parsed.releaseNotes === 'string' ? parsed.releaseNotes : undefined

  if (!version) {
    throw new Error('Windows update manifest (latest.yml) is missing top-level "version"')
  }
  if (!manifestPath) {
    throw new Error('Windows update manifest (latest.yml) is missing top-level "path"')
  }
  if (!sha512) {
    throw new Error('Windows update manifest (latest.yml) is missing top-level "sha512"')
  }
  if (!firstFileUrl) {
    throw new Error('Windows update manifest (latest.yml) is missing "files[0].url"')
  }
  if (firstFileUrl !== manifestPath) {
    throw new Error(
      `latest.yml files[0].url mismatch: expected "${manifestPath}", found "${firstFileUrl}"`
    )
  }
  if (firstFileSha512 && firstFileSha512 !== sha512) {
    throw new Error('latest.yml files[0].sha512 does not match top-level "sha512"')
  }
  return {
    version,
    path: manifestPath,
    sha512,
    firstFileUrl,
    ...(firstFileSha512 ? { firstFileSha512 } : {}),
    ...(releaseDate !== undefined ? { releaseDate } : {}),
    ...(releaseNotes !== undefined ? { releaseNotes } : {})
  }
}

export function computeFileSha512Base64(filePath) {
  return createHash('sha512').update(readFileSync(filePath)).digest('base64')
}

function assertSafeInstallerFilename(installerName) {
  if (
    !installerName ||
    /\s/.test(installerName) ||
    installerName.includes('/') ||
    installerName.includes('\\') ||
    installerName.includes('..') ||
    basename(installerName) !== installerName ||
    !/\.exe$/i.test(installerName)
  ) {
    throw new Error(
      `Invalid installer filename "${installerName}" in latest.yml; expected a plain .exe filename without whitespace`
    )
  }
}

function assertNonEmptyFile(filePath, label) {
  if (!existsSync(filePath)) {
    throw new Error(`Missing required release asset (${label}): ${filePath}`)
  }
  const stats = statSync(filePath)
  if (!stats.isFile() || stats.size <= 0) {
    throw new Error(`Required release asset (${label}) must be a non-empty file: ${filePath}`)
  }
  return stats.size
}

export function prepareAndVerifyCustomWinAssets({
  distDir = DEFAULT_DIST_DIR,
  expectedVersion,
  repo = DEFAULT_CUSTOM_RELEASE_REPO,
  notesFile,
  notes
}) {
  const version = assertValidCustomReleaseVersion(expectedVersion)
  const resolvedDistDir = resolve(distDir)
  const latestYmlPath = join(resolvedDistDir, 'latest.yml')
  assertNonEmptyFile(latestYmlPath, 'latest.yml')

  const originalLatestYmlText = readFileSync(latestYmlPath, 'utf8')
  const manifest = parseWindowsUpdateManifest(originalLatestYmlText)
  if (manifest.version !== version) {
    throw new Error(
      `latest.yml version mismatch: expected "${version}", found "${manifest.version}"`
    )
  }
  assertSafeInstallerFilename(manifest.path)

  const resolvedNotes = resolveCustomReleaseNotes({ version, repo, notesFile, notes })
  const updatedLatestYmlText = upsertReleaseNotesInManifest(
    originalLatestYmlText,
    resolvedNotes.releaseNotes
  )
  writeFileSync(latestYmlPath, updatedLatestYmlText, 'utf8')

  const stableYmlPath = join(resolvedDistDir, 'stable.yml')
  copyFileSync(latestYmlPath, stableYmlPath)

  const latestBytes = readFileSync(latestYmlPath)
  const stableBytes = readFileSync(stableYmlPath)
  if (Buffer.compare(latestBytes, stableBytes) !== 0) {
    throw new Error('stable.yml content does not match latest.yml byte-for-byte after copy')
  }

  const verifiedLatest = parseWindowsUpdateManifest(latestBytes.toString('utf8'))
  const verifiedStable = parseWindowsUpdateManifest(stableBytes.toString('utf8'))
  if (
    !verifiedLatest.releaseNotes ||
    verifiedLatest.releaseNotes !== resolvedNotes.releaseNotes ||
    verifiedStable.releaseNotes !== resolvedNotes.releaseNotes
  ) {
    throw new Error(
      'Generated latest.yml/stable.yml failed post-generation releaseNotes verification'
    )
  }

  const notesFilePath = join(resolvedDistDir, 'release-notes.md')
  writeFileSync(notesFilePath, `${resolvedNotes.releaseNotes}\n`, 'utf8')
  const verifiedNotesBody = normalizeCustomReleaseNotes(readFileSync(notesFilePath, 'utf8'))
  if (verifiedNotesBody !== resolvedNotes.releaseNotes) {
    throw new Error('Generated release-notes.md does not match manifest releaseNotes')
  }

  const blockmapName = `${manifest.path}.blockmap`
  const requiredNames = [manifest.path, blockmapName, 'latest.yml', 'stable.yml']
  const assets = requiredNames.map((name) => {
    const filePath = join(resolvedDistDir, name)
    const size = assertNonEmptyFile(filePath, name)
    return { name, path: filePath, size }
  })

  const installerPath = join(resolvedDistDir, manifest.path)
  const actualSha512 = computeFileSha512Base64(installerPath)
  if (actualSha512 !== manifest.sha512) {
    throw new Error(
      `Installer SHA-512 mismatch for ${manifest.path}: manifest declares "${manifest.sha512}", actual file hash is "${actualSha512}"`
    )
  }

  return {
    tag: `v${version}`,
    version,
    installerName: manifest.path,
    sha512: actualSha512,
    releaseNotes: resolvedNotes.releaseNotes,
    releaseNotesSource: resolvedNotes.source,
    notesFilePath,
    assets
  }
}

export function buildGhReleaseCreateArgs({
  version,
  repo = DEFAULT_CUSTOM_RELEASE_REPO,
  target,
  assetPaths,
  notesFilePath
}) {
  const validatedVersion = assertValidCustomReleaseVersion(version)
  if (!REPO_SLUG_RE.test(repo)) {
    throw new Error(`Invalid repository slug "${repo}"; expected <owner>/<repo>`)
  }
  if (!Array.isArray(assetPaths) || assetPaths.length !== 4) {
    throw new Error(`Expected exactly 4 release assets, got ${assetPaths?.length ?? 0}`)
  }
  if (typeof notesFilePath !== 'string' || !notesFilePath.trim()) {
    throw new Error('Missing required notesFilePath for gh release create')
  }
  const tag = `v${validatedVersion}`
  const args = [
    'release',
    'create',
    tag,
    ...assetPaths,
    '--repo',
    repo,
    '--title',
    `Orca ${tag}`,
    '--latest',
    '--notes-file',
    notesFilePath
  ]
  if (target !== undefined) {
    args.push('--target', assertValidTargetRef(target))
  }
  return args
}

export function parseArgs(argv) {
  let version
  let explicitDryRun = false
  let publish = false
  let skipBuild = false
  let distDir = DEFAULT_DIST_DIR
  let repo = DEFAULT_CUSTOM_RELEASE_REPO
  let target
  let notesFile
  let notes

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const readValue = (flagName) => {
      const equalsIndex = arg.indexOf('=')
      if (equalsIndex !== -1) {
        return arg.slice(equalsIndex + 1)
      }
      const next = argv[index + 1]
      if (next === undefined) {
        throw new Error(`Missing value for ${flagName}`)
      }
      index += 1
      return next
    }

    if (arg === '--dry-run') {
      explicitDryRun = true
    } else if (arg === '--publish') {
      publish = true
    } else if (arg === '--skip-build') {
      skipBuild = true
    } else if (arg === '--version' || arg.startsWith('--version=')) {
      version = readValue('--version')
    } else if (arg === '--dist-dir' || arg.startsWith('--dist-dir=')) {
      distDir = readValue('--dist-dir')
    } else if (arg === '--repo' || arg.startsWith('--repo=')) {
      repo = readValue('--repo')
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      target = assertValidTargetRef(readValue('--target'))
    } else if (arg === '--notes-file' || arg.startsWith('--notes-file=')) {
      notesFile = readValue('--notes-file')
    } else if (arg === '--notes' || arg.startsWith('--notes=')) {
      notes = readValue('--notes')
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (explicitDryRun && publish) {
    throw new Error('Cannot combine --dry-run and --publish')
  }
  const validatedVersion = assertValidCustomReleaseVersion(version)
  if (!REPO_SLUG_RE.test(repo)) {
    throw new Error(`Invalid --repo "${repo}"; expected <owner>/<repo>`)
  }
  if (!distDir || !distDir.trim()) {
    throw new Error('Invalid --dist-dir: must be a non-empty path')
  }
  if (notesFile !== undefined && !notesFile.trim()) {
    throw new Error('Invalid --notes-file: must be a non-empty path')
  }

  // Note: when both --notes-file and --notes are passed, --notes-file takes priority.
  return {
    version: validatedVersion,
    dryRun: !publish,
    publish,
    skipBuild,
    distDir,
    repo,
    ...(target !== undefined ? { target } : {}),
    ...(notesFile !== undefined ? { notesFile } : {}),
    ...(notes !== undefined ? { notes } : {})
  }
}

export function runCustomWinBuild({ version, cwd = process.cwd(), env = process.env }) {
  const validatedVersion = assertValidCustomReleaseVersion(version)
  const buildEnv = {
    ...env,
    ORCA_CUSTOM_RELEASE: '1',
    ORCA_CUSTOM_BUILD_VERSION: validatedVersion
  }
  const pnpm = resolvePnpmCliInvocation()
  const run = (command, args, { shell = false } = {}) => {
    execFileSync(command, args, { cwd, env: buildEnv, shell, stdio: 'inherit' })
  }

  run(pnpm.command, [...pnpm.prefixArgs, 'run', 'build:release'], { shell: pnpm.shell })
  run(process.execPath, [
    'config/scripts/native-build/node-addons/ensure-native-runtime.mjs',
    '--runtime=electron'
  ])
  run(
    pnpm.command,
    [
      ...pnpm.prefixArgs,
      'exec',
      'electron-builder',
      '--config',
      'config/electron-builder.config.cjs',
      '--win',
      '--publish',
      'never'
    ],
    { shell: pnpm.shell }
  )
}

export function main(
  argv = process.argv.slice(2),
  { packageJsonPath = DEFAULT_PACKAGE_JSON_PATH } = {}
) {
  const options = parseArgs(argv)
  const baselineVersion = readBaselinePackageVersion(packageJsonPath)
  assertVersionGreaterThanBaseline(options.version, baselineVersion)
  if (!options.skipBuild) {
    runCustomWinBuild({ version: options.version })
  }
  const prepared = prepareAndVerifyCustomWinAssets({
    distDir: options.distDir,
    expectedVersion: options.version,
    repo: options.repo,
    notesFile: options.notesFile,
    notes: options.notes
  })
  const ghArgs = buildGhReleaseCreateArgs({
    version: options.version,
    repo: options.repo,
    target: options.target,
    assetPaths: prepared.assets.map((asset) => asset.path),
    notesFilePath: prepared.notesFilePath
  })

  console.log(`[custom-win-publish] Verified 4 release assets for ${prepared.tag}:`)
  for (const asset of prepared.assets) {
    console.log(`  - ${asset.name} (${asset.size} bytes)`)
  }
  console.log(
    `[custom-win-publish] Release notes (${prepared.releaseNotesSource}): ${prepared.notesFilePath}`
  )
  console.log(`[custom-win-publish] gh command: gh ${ghArgs.join(' ')}`)

  if (options.dryRun) {
    console.log('[custom-win-publish] Dry run mode active; skipping gh release create.')
    return { ...prepared, ghArgs, published: false }
  }

  execFileSync('gh', ghArgs, { stdio: 'inherit' })
  return { ...prepared, ghArgs, published: true }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
