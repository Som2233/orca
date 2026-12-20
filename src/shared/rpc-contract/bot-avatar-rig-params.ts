import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BOT_AVATAR_RIG_MAX_FILE_BYTES,
  BOT_AVATAR_RIG_MAX_FILES,
  isSafeRigPngFilename
} from '../bots/bot-avatar-rig-contract'
import { requiredString } from './rpc-param-primitives'

const MAX_MANIFEST_JSON_CHARS = 64 * 1024
const MAX_SINGLE_PNG_BASE64_CHARS = Math.ceil(BOT_AVATAR_RIG_MAX_FILE_BYTES / 3) * 4 + 4
const MAX_STAGE_CHUNK_BASE64_CHARS = 600 * 1024
const SAFE_STAGE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/

const SafeRigFilenameSchema = lazyZodSchema(() =>
  z.string().refine(isSafeRigPngFilename, 'Must be a safe relative .png filename')
)

export const BotAvatarRigRead = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    /** When omitted, returns manifest + inline files (when within outbound frame budget).
     *  When set, returns that single referenced PNG as base64. */
    file: SafeRigFilenameSchema.optional()
  })
)

export const BotAvatarRigSet = lazyZodSchema(() =>
  z.union([
    z.object({
      botId: requiredString('Missing bot id'),
      action: z.literal('stage'),
      stageId: z.string().regex(SAFE_STAGE_ID_RE, 'Invalid stage id'),
      file: SafeRigFilenameSchema,
      chunkBase64: z.string().min(1).max(MAX_STAGE_CHUNK_BASE64_CHARS),
      chunkIndex: z.number().int().min(0).max(32),
      chunkCount: z.number().int().min(1).max(32)
    }),
    z.object({
      botId: requiredString('Missing bot id'),
      action: z.literal('commit'),
      stageId: z.string().regex(SAFE_STAGE_ID_RE, 'Invalid stage id'),
      manifestJson: z.string().min(2).max(MAX_MANIFEST_JSON_CHARS)
    }),
    z.object({
      botId: requiredString('Missing bot id'),
      manifestJson: z.string().min(2).max(MAX_MANIFEST_JSON_CHARS),
      files: z
        .record(SafeRigFilenameSchema, z.string().min(1).max(MAX_SINGLE_PNG_BASE64_CHARS))
        .refine(
          (record) => Object.keys(record).length <= BOT_AVATAR_RIG_MAX_FILES,
          `At most ${BOT_AVATAR_RIG_MAX_FILES} rig files are allowed`
        )
    })
  ])
)

export const BotAvatarRigClear = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id')
  })
)

export type BotAvatarRigReadParams = z.infer<typeof BotAvatarRigRead>
export type BotAvatarRigSetParams = z.infer<typeof BotAvatarRigSet>
export type BotAvatarRigClearParams = z.infer<typeof BotAvatarRigClear>
