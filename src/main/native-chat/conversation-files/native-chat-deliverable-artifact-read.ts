// Enforce deliverable artifact containment on the host: scratch root or direct deliverables/ child,
// regular files only, no symlinks at any level, and bounded UTF-8 text preview reads.

import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES,
  NATIVE_CHAT_DELIVERABLES_SUBDIR
} from '../../../shared/native-chat/artifacts/deliverable-artifact-types'
import {
  deliverableArtifactExtension,
  deliverableArtifactMimeKind,
  isSafeDeliverableArtifactPath,
  isTextPreviewableDeliverableArtifact
} from '../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import type {
  AgentSessionDeliverableArtifactReadError,
  AgentSessionReadDeliverableArtifactResult
} from '../../../shared/rpc-contract/structured-agent-session/agent-session-deliverable-artifact-params'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  readBoundedTextPreview,
  trimIncompleteTrailingUtf8
} from './native-chat-deliverable-artifact-preview'

export { trimIncompleteTrailingUtf8 }

const ARTIFACT_OPEN_FLAGS =
  constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)

class DeliverableReadRefusal extends Error {
  constructor(readonly refusal: AgentSessionDeliverableArtifactReadError) {
    super(refusal)
  }
}

function refuse(refusal: AgentSessionDeliverableArtifactReadError): never {
  throw new DeliverableReadRefusal(refusal)
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

async function canonicalScratchDirectory(folder: string): Promise<string> {
  try {
    const parentStats = await lstat(dirname(folder))
    const folderStats = await lstat(folder)
    if (parentStats.isSymbolicLink() || folderStats.isSymbolicLink()) {
      refuse('outside_folder')
    }
    if (!parentStats.isDirectory() || !folderStats.isDirectory()) {
      refuse('not_found')
    }
    return await realpath(folder)
  } catch (error) {
    if (error instanceof DeliverableReadRefusal) {
      throw error
    }
    if (isENOENT(error) || errorCode(error) === 'ENOTDIR') {
      refuse('not_found')
    }
    throw error
  }
}

async function canonicalDeliverablesChild(folderReal: string): Promise<string> {
  const childPath = join(folderReal, NATIVE_CHAT_DELIVERABLES_SUBDIR)
  try {
    const childStats = await lstat(childPath)
    if (childStats.isSymbolicLink()) {
      refuse('outside_folder')
    }
    if (!childStats.isDirectory()) {
      refuse('not_found')
    }
    const childReal = await realpath(childPath)
    if (
      dirname(childReal) !== folderReal ||
      basename(childReal).toLowerCase() !== NATIVE_CHAT_DELIVERABLES_SUBDIR
    ) {
      refuse('outside_folder')
    }
    return childReal
  } catch (error) {
    if (error instanceof DeliverableReadRefusal) {
      throw error
    }
    if (isENOENT(error) || errorCode(error) === 'ENOTDIR') {
      refuse('not_found')
    }
    throw error
  }
}

async function openRegularArtifact(candidate: string): Promise<FileHandle> {
  try {
    const stats = await lstat(candidate)
    if (stats.isSymbolicLink()) {
      refuse('outside_folder')
    }
    return await open(candidate, ARTIFACT_OPEN_FLAGS)
  } catch (error) {
    if (error instanceof DeliverableReadRefusal) {
      throw error
    }
    if (isENOENT(error) || errorCode(error) === 'ENOTDIR') {
      refuse('not_found')
    }
    if (errorCode(error) === 'ELOOP' || errorCode(error) === 'EMLINK') {
      refuse('outside_folder')
    }
    if (errorCode(error) === 'EISDIR') {
      refuse('not_a_file')
    }
    throw error
  }
}

async function assertArtifactStillContained(params: {
  folder: string
  folderReal: string
  parentReal: string
  isSubdir: boolean
  candidate: string
  fileName: string
  opened: Stats
}): Promise<void> {
  let resolved: string
  let current: Stats
  try {
    const [grandParentNow, folderNow, canonicalFolderNow] = await Promise.all([
      lstat(dirname(params.folder)),
      lstat(params.folder),
      lstat(params.folderReal)
    ])
    if (
      grandParentNow.isSymbolicLink() ||
      folderNow.isSymbolicLink() ||
      !sameFile(folderNow, canonicalFolderNow)
    ) {
      refuse('outside_folder')
    }
    if (params.isSubdir) {
      const [subNow, subRealNow] = await Promise.all([
        lstat(join(params.folderReal, NATIVE_CHAT_DELIVERABLES_SUBDIR)),
        lstat(params.parentReal)
      ])
      if (subNow.isSymbolicLink() || !sameFile(subNow, subRealNow)) {
        refuse('outside_folder')
      }
    }
    resolved = await realpath(params.candidate)
    current = await lstat(params.candidate)
  } catch (error) {
    if (error instanceof DeliverableReadRefusal) {
      throw error
    }
    if (isENOENT(error)) {
      refuse('not_found')
    }
    throw error
  }
  if (
    dirname(resolved) !== params.parentReal ||
    basename(resolved).toLowerCase() !== params.fileName.toLowerCase() ||
    current.isSymbolicLink() ||
    !sameFile(current, params.opened)
  ) {
    refuse('outside_folder')
  }
}

async function readContainedArtifact(
  folder: string,
  file: string,
  includePreview: boolean
): Promise<AgentSessionReadDeliverableArtifactResult> {
  if (!isSafeDeliverableArtifactPath(file)) {
    refuse('outside_folder')
  }
  const extension = deliverableArtifactExtension(file)
  if (!extension) {
    refuse('outside_folder')
  }
  const segments = file.split('/')
  const isSubdir = segments.length === 2
  const fileName = segments.at(-1)!

  const folderReal = await canonicalScratchDirectory(folder)
  const parentReal = isSubdir ? await canonicalDeliverablesChild(folderReal) : folderReal
  const candidate = join(parentReal, fileName)
  if (dirname(candidate) !== parentReal) {
    refuse('outside_folder')
  }

  const handle = await openRegularArtifact(candidate)
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      refuse('not_a_file')
    }
    await assertArtifactStillContained({
      folder,
      folderReal,
      parentReal,
      isSubdir,
      candidate,
      fileName,
      opened: stats
    })

    const mimeKind = deliverableArtifactMimeKind(extension)
    const textFormat = isTextPreviewableDeliverableArtifact(file)
    const resolvedPath = isSubdir
      ? join(folder, NATIVE_CHAT_DELIVERABLES_SUBDIR, fileName)
      : join(folder, fileName)

    if (!textFormat || !includePreview) {
      return {
        ok: true,
        exists: true,
        file,
        name: fileName,
        resolvedPath,
        sizeBytes: stats.size,
        extension,
        mimeKind,
        previewable: textFormat,
        truncated: false
      }
    }

    const preview = await readBoundedTextPreview(
      handle,
      NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES,
      stats.size
    )
    if (!preview) {
      return {
        ok: true,
        exists: true,
        file,
        name: fileName,
        resolvedPath,
        sizeBytes: stats.size,
        extension,
        mimeKind,
        previewable: false,
        truncated: false
      }
    }

    return {
      ok: true,
      exists: true,
      file,
      name: fileName,
      resolvedPath,
      sizeBytes: stats.size,
      extension,
      mimeKind,
      previewable: true,
      truncated: preview.truncated,
      previewText: preview.text
    }
  } finally {
    await handle.close()
  }
}

/** Read deliverable artifact metadata and optional bounded UTF-8 text preview from a chat scratch folder. */
export async function readNativeChatDeliverableArtifactFile(
  folder: string,
  file: string,
  options: { includePreview?: boolean } = {}
): Promise<AgentSessionReadDeliverableArtifactResult> {
  try {
    return await readContainedArtifact(folder, file, options.includePreview !== false)
  } catch (error) {
    if (error instanceof DeliverableReadRefusal) {
      return { ok: false, error: error.refusal }
    }
    throw new Error(`deliverable_artifact_read_failed:${errorCode(error) ?? 'unknown'}`, {
      cause: error
    })
  }
}
