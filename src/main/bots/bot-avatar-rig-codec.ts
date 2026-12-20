import {
  BOT_AVATAR_RIG_MAX_FILE_BYTES,
  BOT_AVATAR_RIG_MAX_TOTAL_BYTES,
  type AvatarRigManifest
} from '../../shared/bots/bot-avatar-rig-contract'
import { validateAvatarRigManifest } from '../../shared/bots/bot-avatar-rig-validation'
import { readPngDimensions } from '../../shared/file-preview/raster-image-dimensions'

export function decodeAndValidateAvatarRigPayload(
  manifestJson: string,
  filesBase64: Record<string, string>
): { manifest: AvatarRigManifest; decoded: Map<string, Buffer> } {
  let raw: unknown
  try {
    raw = JSON.parse(manifestJson)
  } catch {
    throw new Error('bot_avatar_rig_manifest_invalid:Invalid JSON')
  }
  const validated = validateAvatarRigManifest(raw)
  if (!validated.ok) {
    throw new Error(`bot_avatar_rig_manifest_invalid:${validated.reason}`)
  }
  const allowed = new Set(validated.files)
  for (const provided of Object.keys(filesBase64)) {
    if (!allowed.has(provided)) {
      throw new Error(`bot_avatar_rig_unexpected_file:${provided}`)
    }
  }
  const decoded = new Map<string, Buffer>()
  let totalBytes = 0
  for (const file of validated.files) {
    const encoded = filesBase64[file]
    if (!encoded) {
      throw new Error(`bot_avatar_rig_file_missing:${file}`)
    }
    const bytes = Buffer.from(encoded, 'base64')
    if (bytes.byteLength === 0 || bytes.byteLength > BOT_AVATAR_RIG_MAX_FILE_BYTES) {
      throw new Error(`bot_avatar_rig_file_invalid:${file}`)
    }
    if (!readPngDimensions(bytes)) {
      throw new Error(`bot_avatar_rig_png_invalid:${file}`)
    }
    totalBytes += bytes.byteLength
    if (totalBytes > BOT_AVATAR_RIG_MAX_TOTAL_BYTES) {
      throw new Error('bot_avatar_rig_too_large')
    }
    decoded.set(file, bytes)
  }
  return { manifest: validated.manifest, decoded }
}
