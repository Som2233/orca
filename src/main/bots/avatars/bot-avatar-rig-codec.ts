import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  BOT_AVATAR_RIG_DIR,
  BOT_AVATAR_RIG_MANIFEST,
  BOT_AVATAR_RIG_MAX_CANVAS,
  BOT_AVATAR_RIG_MAX_FILE_BYTES,
  BOT_AVATAR_RIG_MAX_TOTAL_BYTES,
  listAvatarRigRenderableFiles,
  type AvatarRigManifest
} from '../../../shared/bots/bot-avatar-rig-contract'
import { validateAvatarRigManifest } from '../../../shared/bots/bot-avatar-rig-validation'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { readPngDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import type { BotHomeFilesystem } from '../bot-home'

export const BOT_AVATAR_RIG_MAX_MANIFEST_BYTES = 64 * 1024
const INLINE_BASE64_BUDGET_BYTES = 3 * 1024 * 1024

export type DiskAvatarRigSnapshot = {
  revision: number
  manifest: AvatarRigManifest | null
  files: Map<string, Buffer>
  inlineBase64: Record<string, string> | null
}

export function isValidRigPngBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > BOT_AVATAR_RIG_MAX_FILE_BYTES) {
    return false
  }
  const dims = readPngDimensions(bytes)
  return (
    dims !== null &&
    dims.width > 0 &&
    dims.height > 0 &&
    dims.width <= BOT_AVATAR_RIG_MAX_CANVAS &&
    dims.height <= BOT_AVATAR_RIG_MAX_CANVAS
  )
}

export function decodeAndValidateAvatarRigPayload(
  manifestJson: string,
  filesBase64: Record<string, string>
): { manifest: AvatarRigManifest; decoded: Map<string, Buffer> } {
  if (Buffer.byteLength(manifestJson, 'utf8') > BOT_AVATAR_RIG_MAX_MANIFEST_BYTES) {
    throw new Error('bot_avatar_rig_manifest_invalid:Manifest exceeds 64 KB limit')
  }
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
    if (!isValidRigPngBytes(bytes)) {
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

/** Verifies `filePath` is a non-symlink regular file whose realpath stays inside `rigDir`. */
export async function isSafeContainmentFile(
  fs: BotHomeFilesystem,
  rigDir: string,
  filePath: string,
  maxBytes: number
): Promise<boolean> {
  if (fs.lstatEntry) {
    const dirInfo = await fs.lstatEntry(rigDir)
    if (!dirInfo || dirInfo.isSymbolicLink || !dirInfo.isDirectory) {
      return false
    }
    const fileInfo = await fs.lstatEntry(filePath)
    if (!fileInfo || fileInfo.isSymbolicLink || !fileInfo.isFile || fileInfo.size > maxBytes) {
      return false
    }
  }
  if (fs.realpath) {
    const [realDir, realFile] = await Promise.all([fs.realpath(rigDir), fs.realpath(filePath)])
    if (!realDir || !realFile) {
      return false
    }
    const normDir = normalizeRuntimePathForComparison(realDir)
      .replaceAll('\\', '/')
      .replace(/\/+$/, '')
    const normFile = normalizeRuntimePathForComparison(realFile).replaceAll('\\', '/')
    if (!normFile.startsWith(`${normDir}/`)) {
      return false
    }
  }
  return true
}

/** Atomically installs a rig via sibling temp directory + backup-and-rollback swap. */
export async function writeAvatarRigAtomically(
  fs: BotHomeFilesystem,
  botFolder: string,
  manifest: AvatarRigManifest,
  decoded: ReadonlyMap<string, Buffer>
): Promise<void> {
  const rigDir = join(botFolder, BOT_AVATAR_RIG_DIR)
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  if (!fs.renamePath) {
    await fs.removeTree(rigDir)
    await fs.makeDirectory(rigDir)
    await fs.writeText(join(rigDir, BOT_AVATAR_RIG_MANIFEST), manifestText)
    for (const [file, bytes] of decoded.entries()) {
      await fs.writeBytes(join(rigDir, file), bytes)
    }
    return
  }

  const nonce = randomUUID().slice(0, 12)
  const tmpDir = join(botFolder, `${BOT_AVATAR_RIG_DIR}.tmp-${nonce}`)
  const backupDir = join(botFolder, `${BOT_AVATAR_RIG_DIR}.bak-${nonce}`)
  let movedOldToBackup = false
  try {
    await fs.makeDirectory(tmpDir)
    await fs.writeText(join(tmpDir, BOT_AVATAR_RIG_MANIFEST), manifestText)
    for (const [file, bytes] of decoded.entries()) {
      await fs.writeBytes(join(tmpDir, file), bytes)
    }
    const existing = fs.lstatEntry
      ? (await fs.lstatEntry(rigDir)) !== null
      : (await fs.readText(join(rigDir, BOT_AVATAR_RIG_MANIFEST))) !== null
    if (existing) {
      await fs.renamePath(rigDir, backupDir)
      movedOldToBackup = true
    }
    await fs.renamePath(tmpDir, rigDir)
    if (movedOldToBackup) {
      await fs.removeTree(backupDir).catch(() => undefined)
    }
  } catch (error) {
    if (movedOldToBackup) {
      await fs.renamePath(backupDir, rigDir).catch(() => undefined)
    }
    await fs.removeTree(tmpDir).catch(() => undefined)
    throw error
  }
}

/** Reads and validates renderable layers from `<botFolder>/avatar-rig/` with symlink/size/IHDR checks. */
export async function readAvatarRigSnapshotFromDisk(
  fs: BotHomeFilesystem,
  botFolder: string,
  revision: number
): Promise<DiskAvatarRigSnapshot> {
  const empty: DiskAvatarRigSnapshot = {
    revision,
    manifest: null,
    files: new Map(),
    inlineBase64: null
  }
  const rigDir = join(botFolder, BOT_AVATAR_RIG_DIR)
  const manifestPath = join(rigDir, BOT_AVATAR_RIG_MANIFEST)
  if (!(await isSafeContainmentFile(fs, rigDir, manifestPath, BOT_AVATAR_RIG_MAX_MANIFEST_BYTES))) {
    return empty
  }
  const manifestText = await fs.readText(manifestPath)
  if (manifestText === null) {
    return empty
  }
  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(manifestText)
  } catch {
    return empty
  }
  const validated = validateAvatarRigManifest(parsedRaw)
  if (!validated.ok) {
    return empty
  }
  const renderFiles = listAvatarRigRenderableFiles(validated.manifest)
  const fileMap = new Map<string, Buffer>()
  let totalBytes = 0
  const reads = await Promise.all(
    renderFiles.map(async (file) => {
      const filePath = join(rigDir, file)
      const safe = await isSafeContainmentFile(fs, rigDir, filePath, BOT_AVATAR_RIG_MAX_FILE_BYTES)
      return { file, bytes: safe ? await fs.readBytes(filePath) : null }
    })
  )
  for (const { file, bytes } of reads) {
    if (!bytes || !isValidRigPngBytes(bytes)) {
      return empty
    }
    totalBytes += bytes.byteLength
    if (totalBytes > BOT_AVATAR_RIG_MAX_TOTAL_BYTES) {
      return empty
    }
    fileMap.set(file, bytes)
  }
  const estimatedBase64 = Math.ceil((totalBytes * 4) / 3)
  const inlineBase64 =
    estimatedBase64 <= INLINE_BASE64_BUDGET_BYTES
      ? Object.fromEntries([...fileMap.entries()].map(([f, b]) => [f, b.toString('base64')]))
      : null
  return { revision, manifest: validated.manifest, files: fileMap, inlineBase64 }
}
