#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolvePnpmCliInvocation } from '../tool-invocation/pnpm-cli-invocation.mjs'

export const CUSTOM_RELEASE_VERSION_RE = /^\d+\.\d+\.\d+-custom\.\d+$/
export const DEFAULT_CUSTOM_RELEASE_REPO = 'Som2233/orca'
export const DEFAULT_DIST_DIR = 'dist'
const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

export function isValidCustomReleaseVersion(version) {
  return typeof version === 'string' && CUSTOM_RELEASE_VERSION_RE.test(version.trim())
}

export function assertValidCustomReleaseVersion(version) {
  if (typeof version !== 'string' || !CUSTOM_RELEASE_VERSION_RE.test(version.trim())) {
    throw new Error(
      `Invalid custom release version "${String(version ?? '')}"; expected <major>.<minor>.<patch>-custom.<n>`
    )
  }
  return version.trim()
}

function unquoteYamlScalar(rawValue) {
  const trimmed = rawValue.trim()
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseWindowsUpdateManifest(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim().length === 0) {
    throw new Error('Windows update manifest (latest.yml) is empty')
  }
  const fields = {}
  const normalizedText = manifestText.replace(/^\uFEFF/, '')
  for (const rawLine of normalizedText.split(/\r?\n/)) {
    if (!rawLine || /^\s/.test(rawLine) || rawLine.startsWith('#')) {
      continue
    }
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(rawLine)
    if (!match) {
      continue
    }
    const [, key, rawValue] = match
    if (key === 'version' || key === 'path' || key === 'sha512') {
      fields[key] = unquoteYamlScalar(rawValue)
    }
  }
  if (!fields.version) {
    throw new Error('Windows update manifest (latest.yml) is missing top-level "version"')
  }
  if (!fields.path) {
    throw new Error('Windows update manifest (latest.yml) is missing top-level "path"')
  }
  if (!fields.sha512) {
    throw new Error('Windows update manifest (latest.yml) is missing top-level "sha512"')
  }
  return {
    version: fields.version,
    path: fields.path,
    sha512: fields.sha512
  }
}

function assertSafeInstallerFilename(installerName) {
  if (
    !installerName ||
    installerName.includes('/') ||
    installerName.includes('\\') ||
    installerName.includes('..') ||
    basename(installerName) !== installerName ||
    !/\.exe$/i.test(installerName)
  ) {
    throw new Error(
      `Invalid installer filename "${installerName}" in latest.yml; expected a plain .exe filename`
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

export function prepareAndVerifyCustomWinAssets({ distDir = DEFAULT_DIST_DIR, expectedVersion }) {
  const version = assertValidCustomReleaseVersion(expectedVersion)
  const resolvedDistDir = resolve(distDir)
  const latestYmlPath = join(resolvedDistDir, 'latest.yml')
  assertNonEmptyFile(latestYmlPath, 'latest.yml')

  const latestYmlText = readFileSync(latestYmlPath, 'utf8')
  const manifest = parseWindowsUpdateManifest(latestYmlText)
  if (manifest.version !== version) {
    throw new Error(
      `latest.yml version mismatch: expected "${version}", found "${manifest.version}"`
    )
  }
  assertSafeInstallerFilename(manifest.path)

  const stableYmlPath = join(resolvedDistDir, 'stable.yml')
  copyFileSync(latestYmlPath, stableYmlPath)
  const stableYmlText = readFileSync(stableYmlPath, 'utf8')
  if (stableYmlText !== latestYmlText) {
    throw new Error('stable.yml content does not match latest.yml after copy')
  }

  const blockmapName = `${manifest.path}.blockmap`
  const requiredNames = [manifest.path, blockmapName, 'latest.yml', 'stable.yml']
  const assets = requiredNames.map((name) => {
    const filePath = join(resolvedDistDir, name)
    const size = assertNonEmptyFile(filePath, name)
    return { name, path: filePath, size }
  })

  return {
    tag: `v${version}`,
    version,
    installerName: manifest.path,
    sha512: manifest.sha512,
    assets
  }
}

export function buildGhReleaseCreateArgs({
  version,
  repo = DEFAULT_CUSTOM_RELEASE_REPO,
  target,
  assetPaths
}) {
  const validatedVersion = assertValidCustomReleaseVersion(version)
  if (!REPO_SLUG_RE.test(repo)) {
    throw new Error(`Invalid repository slug "${repo}"; expected <owner>/<repo>`)
  }
  if (!Array.isArray(assetPaths) || assetPaths.length !== 4) {
    throw new Error(`Expected exactly 4 release assets, got ${assetPaths?.length ?? 0}`)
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
    '--generate-notes'
  ]
  if (target) {
    args.push('--target', target)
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

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const readValue = (flagName) => {
      const equalsIndex = arg.indexOf('=')
      if (equalsIndex !== -1) {
        return arg.slice(equalsIndex + 1)
      }
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) {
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
      target = readValue('--target')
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

  return {
    version: validatedVersion,
    dryRun: !publish,
    publish,
    skipBuild,
    distDir,
    repo,
    ...(target ? { target } : {})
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

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  if (!options.skipBuild) {
    runCustomWinBuild({ version: options.version })
  }
  const prepared = prepareAndVerifyCustomWinAssets({
    distDir: options.distDir,
    expectedVersion: options.version
  })
  const ghArgs = buildGhReleaseCreateArgs({
    version: options.version,
    repo: options.repo,
    target: options.target,
    assetPaths: prepared.assets.map((asset) => asset.path)
  })

  console.log(`[custom-win-publish] Verified 4 release assets for ${prepared.tag}:`)
  for (const asset of prepared.assets) {
    console.log(`  - ${asset.name} (${asset.size} bytes)`)
  }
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
