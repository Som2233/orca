// Low-level symlink-safe file validation and bounded copy helpers for reply deliverable artifacts.

import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { NATIVE_CHAT_DELIVERABLES_SUBDIR } from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import {
  deliverableArtifactExtension,
  isSafeDeliverableArtifactPath
} from '../../../../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import { isWindowsReservedDeviceName } from '../../../../../filesystem/windows-entry-name'
import { isENOENT } from '../../../../../filesystem/local-file-io/filesystem-path-containment'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { trimIncompleteTrailingUtf8 } from '../../../../../native-chat/conversation-files/native-chat-deliverable-artifact-preview'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { hasControlCharacter } from './reply-artifact-metadata'

export const MAX_REPLY_ARTIFACT_BYTES = 50 * 1024 * 1024

const MARKDOWN_SNIPPET_MAX_BYTES = 16 * 1024
const COPY_CHUNK_BYTES = 64 * 1024
const SOURCE_OPEN_FLAGS =
  constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
const DEST_OPEN_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

export async function openValidatedSourceArtifact(rawPath: string): Promise<{
  handle: FileHandle
  extension: string
  baseName: string
}> {
  if (!rawPath || !isAbsolute(rawPath) || hasControlCharacter(rawPath)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Deliverable artifact path must be an absolute file path: "${rawPath}".`
    )
  }
  if (isWindowsReservedDeviceName(rawPath)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Deliverable artifact path is not allowed: "${rawPath}".`
    )
  }
  const baseName = basename(rawPath)
  const extension = deliverableArtifactExtension(baseName)
  if (!extension) {
    throw new OrchestrationError(
      'invalid_argument',
      `Deliverable artifact "${baseName}" has an unsupported extension.`
    )
  }

  let preStats: Stats
  try {
    preStats = await lstat(rawPath)
  } catch (error) {
    if (isENOENT(error) || errorCode(error) === 'ENOTDIR') {
      throw new OrchestrationError(
        'invalid_argument',
        `Deliverable artifact file not found: "${rawPath}".`
      )
    }
    throw error
  }
  if (preStats.isSymbolicLink() || !preStats.isFile()) {
    throw new OrchestrationError(
      'invalid_argument',
      preStats.isSymbolicLink()
        ? `Deliverable artifact cannot be a symbolic link: "${rawPath}".`
        : `Deliverable artifact must be a regular file: "${rawPath}".`
    )
  }

  let handle: FileHandle
  try {
    handle = await open(rawPath, SOURCE_OPEN_FLAGS)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new OrchestrationError(
        'invalid_argument',
        `Deliverable artifact cannot be a symbolic link: "${rawPath}".`
      )
    }
    if (isENOENT(error)) {
      throw new OrchestrationError(
        'invalid_argument',
        `Deliverable artifact file not found: "${rawPath}".`
      )
    }
    throw error
  }

  try {
    const stats = await handle.stat()
    if (!stats.isFile() || !sameFile(preStats, stats)) {
      throw new OrchestrationError(
        'invalid_argument',
        `Deliverable artifact must be a regular file: "${rawPath}".`
      )
    }
    if (stats.size > MAX_REPLY_ARTIFACT_BYTES) {
      throw new OrchestrationError(
        'invalid_argument',
        `Deliverable artifact "${baseName}" exceeds the 50 MiB limit.`
      )
    }
    return { handle, extension, baseName }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function ensureDeliverablesDirectory(
  stateDirectory: string,
  recipientSessionId: string
): Promise<string> {
  const scratchDir = nativeChatScratchFolderFor(stateDirectory, recipientSessionId)
  await mkdir(scratchDir, { recursive: true, mode: 0o700 })
  const scratchStats = await lstat(scratchDir)
  if (scratchStats.isSymbolicLink() || !scratchStats.isDirectory()) {
    throw new OrchestrationError('invalid_argument', 'Recipient scratch directory is unavailable.')
  }
  const scratchReal = await realpath(scratchDir)
  const deliverablesDir = join(scratchReal, NATIVE_CHAT_DELIVERABLES_SUBDIR)
  await mkdir(deliverablesDir, { recursive: true, mode: 0o700 })
  const deliverablesStats = await lstat(deliverablesDir)
  if (deliverablesStats.isSymbolicLink() || !deliverablesStats.isDirectory()) {
    throw new OrchestrationError(
      'invalid_argument',
      'Recipient deliverables directory cannot be a symbolic link.'
    )
  }
  const deliverablesReal = await realpath(deliverablesDir)
  if (
    dirname(deliverablesReal) !== scratchReal ||
    basename(deliverablesReal).toLowerCase() !== NATIVE_CHAT_DELIVERABLES_SUBDIR
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Recipient deliverables directory failed containment check.'
    )
  }
  return deliverablesReal
}

export async function openUniqueDestinationFile(
  deliverablesDir: string,
  stem: string,
  extension: string
): Promise<{ handle: FileHandle; fileName: string; filePath: string }> {
  for (let suffix = 1; suffix <= 999; suffix += 1) {
    const fileName = suffix === 1 ? `${stem}${extension}` : `${stem}-${suffix}${extension}`
    if (!isSafeDeliverableArtifactPath(`${NATIVE_CHAT_DELIVERABLES_SUBDIR}/${fileName}`)) {
      continue
    }
    const filePath = join(deliverablesDir, fileName)
    try {
      return { handle: await open(filePath, DEST_OPEN_FLAGS, 0o600), fileName, filePath }
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        continue
      }
      throw error
    }
  }
  throw new OrchestrationError(
    'invalid_argument',
    `Could not allocate a unique filename for "${stem}${extension}".`
  )
}

export async function copyFileBounded(
  source: FileHandle,
  destination: FileHandle,
  captureMarkdownPrefix: boolean,
  maxBytes: number = MAX_REPLY_ARTIFACT_BYTES
): Promise<{ sizeBytes: number; markdownPrefix: string; sha256: string }> {
  const chunk = Buffer.allocUnsafe(COPY_CHUNK_BYTES)
  const hasher = createHash('sha256')
  const prefixChunks: Buffer[] = []
  let prefixBytes = 0
  let totalBytes = 0
  while (true) {
    const { bytesRead } = await source.read(chunk, 0, COPY_CHUNK_BYTES, totalBytes)
    if (bytesRead === 0) {
      break
    }
    hasher.update(chunk.subarray(0, bytesRead))
    totalBytes += bytesRead
    if (totalBytes > maxBytes) {
      throw new OrchestrationError(
        'invalid_argument',
        'Deliverable artifact exceeds the 50 MiB limit.'
      )
    }
    let written = 0
    while (written < bytesRead) {
      const result = await destination.write(
        chunk,
        written,
        bytesRead - written,
        totalBytes - bytesRead + written
      )
      written += result.bytesWritten
    }
    if (captureMarkdownPrefix && prefixBytes < MARKDOWN_SNIPPET_MAX_BYTES) {
      const take = Math.min(bytesRead, MARKDOWN_SNIPPET_MAX_BYTES - prefixBytes)
      prefixChunks.push(Buffer.from(chunk.subarray(0, take)))
      prefixBytes += take
    }
  }
  const rawPrefix = prefixChunks.length > 0 ? Buffer.concat(prefixChunks) : null
  const markdownPrefix = rawPrefix
    ? (totalBytes > rawPrefix.length ? trimIncompleteTrailingUtf8(rawPrefix) : rawPrefix).toString(
        'utf-8'
      )
    : ''
  return {
    sizeBytes: totalBytes,
    markdownPrefix,
    sha256: hasher.digest('hex')
  }
}
