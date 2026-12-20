import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_AVATAR_RIG_MANIFEST,
  BOT_AVATAR_RIG_MAX_CANVAS,
  BOT_AVATAR_RIG_MAX_FILE_BYTES,
  BOT_AVATAR_RIG_MAX_TOTAL_BYTES,
  type AvatarRigManifest
} from '../../shared/bots/bot-avatar-rig-contract'
import { validateAvatarRigManifest } from '../../shared/bots/bot-avatar-rig-validation'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { readPngDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

const SINGLE_SHOT_BASE64_BUDGET = 420 * 1024
const STAGE_CHUNK_BASE64_SIZE = 400 * 1024
const MAX_LOCAL_MANIFEST_BYTES = 64 * 1024

export type LoadedLocalAvatarRig = {
  manifest: AvatarRigManifest
  manifestJson: string
  files: Record<string, string>
  totalBytes: number
}

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

export type LocalRigStat = {
  isDirectory: () => boolean
  isFile: () => boolean
  isSymbolicLink: () => boolean
  size: number
}

export type LocalRigFsOps = {
  lstat: (path: string) => Promise<LocalRigStat>
  realpath: (path: string) => Promise<string>
  readFileText: (path: string) => Promise<string>
  readFileBytes: (path: string) => Promise<Buffer>
}

const DEFAULT_FS_OPS: LocalRigFsOps = {
  lstat: (path) => lstat(path),
  realpath: (path) => realpath(path),
  readFileText: (path) => readFile(path, 'utf8'),
  readFileBytes: (path) => readFile(path)
}

async function assertContainedRegularFile(
  fsOps: LocalRigFsOps,
  realDirPrefix: string,
  filePath: string,
  label: string
): Promise<LocalRigStat> {
  let info: LocalRigStat
  try {
    info = await fsOps.lstat(filePath)
  } catch {
    invalid(`Missing ${label}`)
  }
  if (info.isSymbolicLink()) {
    invalid(`Refusing symbolic link for ${label}`)
  }
  if (!info.isFile()) {
    invalid(`${label} is not a regular file`)
  }
  let resolvedFile: string
  try {
    resolvedFile = await fsOps.realpath(filePath)
  } catch {
    invalid(`Can't resolve path for ${label}`)
  }
  const normFile = normalizeRuntimePathForComparison(resolvedFile).replaceAll('\\', '/')
  if (!normFile.startsWith(realDirPrefix)) {
    invalid(`${label} resolves outside the rig directory`)
  }
  return info
}

/** Reads and strictly validates a local avatar rig directory before uploading to a bot host. */
export async function loadLocalAvatarRigDirectory(
  inputDir: string,
  cwd?: string,
  fsOps: LocalRigFsOps = DEFAULT_FS_OPS
): Promise<LoadedLocalAvatarRig> {
  const absoluteDir = cwd === undefined ? resolve(inputDir) : resolve(cwd, inputDir)
  let dirStat: LocalRigStat
  try {
    dirStat = await fsOps.lstat(absoluteDir)
  } catch {
    invalid(`Can't open rig directory: ${inputDir}`)
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    invalid(
      `${inputDir} is not a regular directory. Pass --dir <local-rig-dir> containing rig.json.`
    )
  }
  let realDir: string
  try {
    realDir = await fsOps.realpath(absoluteDir)
  } catch {
    invalid(`Can't resolve rig directory: ${inputDir}`)
  }
  const realDirPrefix = `${normalizeRuntimePathForComparison(realDir).replaceAll('\\', '/').replace(/\/+$/, '')}/`

  const manifestPath = join(absoluteDir, BOT_AVATAR_RIG_MANIFEST)
  const manifestStat = await assertContainedRegularFile(
    fsOps,
    realDirPrefix,
    manifestPath,
    BOT_AVATAR_RIG_MANIFEST
  )
  if (manifestStat.size === 0 || manifestStat.size > MAX_LOCAL_MANIFEST_BYTES) {
    invalid(`${BOT_AVATAR_RIG_MANIFEST} exceeds the 64 KB size limit.`)
  }
  let manifestText: string
  try {
    manifestText = await fsOps.readFileText(manifestPath)
  } catch {
    invalid(`Missing ${BOT_AVATAR_RIG_MANIFEST} in ${inputDir}.`)
  }
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(manifestText)
  } catch {
    invalid(`Invalid JSON in ${BOT_AVATAR_RIG_MANIFEST}.`)
  }
  const validated = validateAvatarRigManifest(rawManifest)
  if (!validated.ok) {
    invalid(`Invalid ${BOT_AVATAR_RIG_MANIFEST}: ${validated.reason}`)
  }
  const files: Record<string, string> = {}
  let totalBytes = 0
  for (const filename of validated.files) {
    const filePath = join(absoluteDir, filename)
    const fileStat = await assertContainedRegularFile(
      fsOps,
      realDirPrefix,
      filePath,
      `referenced PNG layer: ${filename}`
    )
    if (fileStat.size === 0 || fileStat.size > BOT_AVATAR_RIG_MAX_FILE_BYTES) {
      invalid(
        `Layer ${filename} exceeds the ${Math.floor(BOT_AVATAR_RIG_MAX_FILE_BYTES / 1024)} KB limit.`
      )
    }
    const bytes = await fsOps.readFileBytes(filePath)
    const dims = readPngDimensions(bytes)
    if (!dims) {
      invalid(`Layer ${filename} is not a valid PNG image.`)
    }
    if (dims.width > BOT_AVATAR_RIG_MAX_CANVAS || dims.height > BOT_AVATAR_RIG_MAX_CANVAS) {
      invalid(
        `Layer ${filename} (${dims.width}x${dims.height} px) exceeds the ${BOT_AVATAR_RIG_MAX_CANVAS}x${BOT_AVATAR_RIG_MAX_CANVAS} px limit.`
      )
    }
    totalBytes += bytes.byteLength
    if (totalBytes > BOT_AVATAR_RIG_MAX_TOTAL_BYTES) {
      invalid(
        `Total rig size exceeds the ${Math.floor(BOT_AVATAR_RIG_MAX_TOTAL_BYTES / (1024 * 1024))} MB limit.`
      )
    }
    files[filename] = bytes.toString('base64')
  }
  return {
    manifest: validated.manifest,
    manifestJson: JSON.stringify(validated.manifest),
    files,
    totalBytes
  }
}

export const BOT_AVATAR_RIG_HANDLERS: Record<string, CommandHandler> = {
  'bot set-avatar-rig': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const clear = flags.has('clear')
    const dir = getPresentNonBlankStringFlag(flags, 'dir')
    if (clear && dir) {
      invalid('Pass either --dir <local-rig-dir> or --clear, not both.')
    }
    if (!clear && !dir) {
      invalid('Pass --dir <local-rig-dir> to install a rig, or --clear to remove it.')
    }
    const bot = await findBot(client, selector)
    if (clear) {
      const result = await callBots<{ bot: Bot; cleared: boolean }>(
        client,
        'bots.avatar.rig.clear',
        { botId: bot.id }
      )
      printResult(result, json, ({ bot: updated, cleared }) =>
        cleared
          ? `Cleared ${updated.name}'s avatar rig (revision ${updated.avatarRevision ?? 0}).`
          : `${updated.name} had no avatar rig installed.`
      )
      return
    }
    const loaded = await loadLocalAvatarRigDirectory(dir!)
    const totalBase64 = Object.values(loaded.files).reduce(
      (sum, encoded) => sum + encoded.length,
      0
    )
    if (totalBase64 <= SINGLE_SHOT_BASE64_BUDGET) {
      const result = await callBots<{ bot: Bot; fileCount: number }>(
        client,
        'bots.avatar.rig.set',
        {
          botId: bot.id,
          manifestJson: loaded.manifestJson,
          files: loaded.files
        }
      )
      printResult(
        result,
        json,
        ({ bot: updated, fileCount }) =>
          `Installed avatar rig for ${updated.name} (${fileCount} PNG layers, revision ${updated.avatarRevision ?? 0}).`
      )
      return
    }
    const stageId = randomUUID().replaceAll('-', '')
    for (const [file, encoded] of Object.entries(loaded.files)) {
      const chunkCount = Math.max(1, Math.ceil(encoded.length / STAGE_CHUNK_BASE64_SIZE))
      for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const start = chunkIndex * STAGE_CHUNK_BASE64_SIZE
        await callBots<{ staged: true }>(client, 'bots.avatar.rig.set', {
          botId: bot.id,
          action: 'stage',
          stageId,
          file,
          chunkBase64: encoded.slice(start, start + STAGE_CHUNK_BASE64_SIZE),
          chunkIndex,
          chunkCount
        })
      }
    }
    const result = await callBots<{ bot: Bot; fileCount: number }>(client, 'bots.avatar.rig.set', {
      botId: bot.id,
      action: 'commit',
      stageId,
      manifestJson: loaded.manifestJson
    })
    printResult(
      result,
      json,
      ({ bot: updated, fileCount }) =>
        `Installed avatar rig for ${updated.name} (${fileCount} PNG layers, revision ${updated.avatarRevision ?? 0}).`
    )
  }
}
