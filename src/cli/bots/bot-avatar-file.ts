import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_SIZE } from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import { errorMessage } from '../../shared/errors/error-message'
import { readPngDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { pairedRequestFileBudget } from '../../shared/remote-runtime/paired-request-budget'
import type { BotAvatarUploadParams } from '../../shared/rpc-contract/bot-avatar-params'
import { RuntimeClientError } from '../runtime/connection/types'

/** Raw PNG byte budget whose base64 fits a single paired-host RPC frame alongside request fields. */
export const BOT_AVATAR_CLI_MAX_BYTES = pairedRequestFileBudget(1024)
const BOT_AVATAR_CLI_MAX_KB = Math.floor(BOT_AVATAR_CLI_MAX_BYTES / 1024)

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function oversizeMessage(byteLength: number): string {
  const actualKb = Math.ceil(byteLength / 1024)
  return `That picture is ${actualKb} KB, over the ${BOT_AVATAR_CLI_MAX_KB} KB CLI limit. Scale or compress the PNG to ${BOT_AVATAR_SIZE} px, or set it in Orca's bot settings.`
}

function fsErrorDetail(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const { code } = error
    if (code === 'ENOENT') {
      return 'file not found'
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return 'permission denied'
    }
    if (code === 'ENOTDIR') {
      return 'not a directory'
    }
  }
  return errorMessage(error)
}

function isJpegHeader(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

export function getAvatarFlag(flags: Map<string, string | boolean>): string | undefined {
  if (!flags.has('avatar')) {
    return undefined
  }
  const value = flags.get('avatar')
  if (typeof value !== 'string' || value.trim().length === 0) {
    invalid('Missing --avatar <path-to-png>.')
  }
  return value
}

export function validateBotAvatarPngBytes(bytes: Uint8Array): string {
  if (bytes.byteLength > BOT_AVATAR_CLI_MAX_BYTES) {
    invalid(oversizeMessage(bytes.byteLength))
  }
  if (isJpegHeader(bytes)) {
    invalid(
      `--avatar takes a PNG file, not a JPEG. Convert it to a square PNG (${BOT_AVATAR_SIZE} to ${MAX_BOT_AVATAR_SIZE} px, at most ${BOT_AVATAR_CLI_MAX_KB} KB), or set it in Orca's bot settings.`
    )
  }
  const dimensions = readPngDimensions(bytes)
  if (!dimensions) {
    invalid(
      `--avatar must be a valid PNG file (square, ${BOT_AVATAR_SIZE} to ${MAX_BOT_AVATAR_SIZE} px, at most ${BOT_AVATAR_CLI_MAX_KB} KB).`
    )
  }
  if (
    dimensions.width !== dimensions.height ||
    dimensions.width < BOT_AVATAR_SIZE ||
    dimensions.width > MAX_BOT_AVATAR_SIZE
  ) {
    invalid(
      `That PNG is ${dimensions.width}x${dimensions.height} px. Bot pictures must be a square PNG between ${BOT_AVATAR_SIZE} and ${MAX_BOT_AVATAR_SIZE} px (at most ${BOT_AVATAR_CLI_MAX_KB} KB), or set it in Orca's bot settings.`
    )
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

export async function readBotAvatarPng(inputPath: string, cwd?: string): Promise<string> {
  const absolute = cwd === undefined ? resolve(inputPath) : resolve(cwd, inputPath)
  let stats: Awaited<ReturnType<typeof stat>>
  try {
    stats = await stat(absolute)
  } catch (error) {
    invalid(`Can't read ${inputPath}: ${fsErrorDetail(error)}.`)
  }
  if (!stats.isFile()) {
    invalid(`${inputPath} is not a file. Pass a path to a PNG image.`)
  }
  if (stats.size > BOT_AVATAR_CLI_MAX_BYTES) {
    invalid(oversizeMessage(stats.size))
  }
  let bytes: Buffer
  try {
    bytes = await readFile(absolute)
  } catch (error) {
    invalid(`Can't read ${inputPath}: ${fsErrorDetail(error)}.`)
  }
  return validateBotAvatarPngBytes(bytes)
}

export function buildBotAvatarUploadParams(
  bot: Pick<Bot, 'id' | 'avatarRevision' | 'avatarRevisionEpoch'>,
  png: string
): BotAvatarUploadParams {
  return {
    botId: bot.id,
    png,
    expectedAvatarRevision: bot.avatarRevision ?? 0,
    ...(bot.avatarRevisionEpoch ? { expectedAvatarEpoch: bot.avatarRevisionEpoch } : {})
  }
}

export function mapBotAvatarUploadError(error: unknown): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.code === 'bot_avatar_changed') {
    return new RuntimeClientError(
      'bot_avatar_changed',
      "This bot's picture changed while the command was running, so it was left untouched. Run the command again to replace it."
    )
  }
  if (error.code === 'bot_avatar_invalid') {
    return new RuntimeClientError(
      'bot_avatar_invalid',
      `The host refused that picture. Pass a square PNG between ${BOT_AVATAR_SIZE} and ${MAX_BOT_AVATAR_SIZE} px (at most ${BOT_AVATAR_CLI_MAX_KB} KB), or set it in Orca's bot settings.`
    )
  }
  return error
}
