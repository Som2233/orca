// Enforce deliverable artifact containment on the host: scratch root or direct deliverables/ child,
// regular files only, no symlinks at any level, and bounded UTF-8 text preview reads.

import { constants, type BigIntStats } from 'node:fs'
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

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function sameCanonicalDir(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

async function canonicalScratchDirectory(folder: string): Promise<string> {
  try {
    const parentStats = await lstat(dirname(folder), { bigint: true })
    const folderStats = await lstat(folder, { bigint: true })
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
    const childStats = await lstat(childPath, { bigint: true })
    if (childStats.isSymbolicLink()) {
      refuse('outside_folder')
    }
    if (!childStats.isDirectory()) {
      refuse('not_found')
    }
    const childReal = await realpath(childPath)
    if (
      !sameCanonicalDir(dirname(childReal), folderReal) ||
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
    const stats = await lstat(candidate, { bigint: true })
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
  opened: BigIntStats
}): Promise<void> {
  let resolved: string
  let current: BigIntStats
  try {
    const [grandParentNow, folderNow, canonicalFolderNow] = await Promise.all([
      lstat(dirname(params.folder), { bigint: true }),
      lstat(params.folder, { bigint: true }),
      lstat(params.folderReal, { bigint: true })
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
        lstat(join(params.folderReal, NATIVE_CHAT_DELIVERABLES_SUBDIR), { bigint: true }),
        lstat(params.parentReal, { bigint: true })
      ])
      if (subNow.isSymbolicLink() || !sameFile(subNow, subRealNow)) {
        refuse('outside_folder')
      }
    }
    resolved = await realpath(params.candidate)
    current = await lstat(params.candidate, { bigint: true })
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
    !sameCanonicalDir(dirname(resolved), params.parentReal) ||
    basename(resolved).toLowerCase() !== params.fileName.toLowerCase() ||
    current.isSymbolicLink() ||
    !sameFile(current, params.opened)
  ) {
    refuse('outside_folder')
  }
}

async function readContainedFromParent(params: {
  folder: string
  folderReal: string
  file: string
  fileName: string
  isSubdir: boolean
  includePreview: boolean
}): Promise<AgentSessionReadDeliverableArtifactResult> {
  const extension = deliverableArtifactExtension(params.file)
  if (!extension) {
    refuse('outside_folder')
  }
  const parentReal = params.isSubdir
    ? await canonicalDeliverablesChild(params.folderReal)
    : params.folderReal
  const candidate = join(parentReal, params.fileName)
  if (!sameCanonicalDir(dirname(candidate), parentReal)) {
    refuse('outside_folder')
  }

  const handle = await openRegularArtifact(candidate)
  try {
    const stats = await handle.stat({ bigint: true })
    if (!stats.isFile()) {
      refuse('not_a_file')
    }
    await assertArtifactStillContained({
      folder: params.folder,
      folderReal: params.folderReal,
      parentReal,
      isSubdir: params.isSubdir,
      candidate,
      fileName: params.fileName,
      opened: stats
    })

    const sizeBytes = Number(stats.size)
    const textFormat = isTextPreviewableDeliverableArtifact(params.file)
    const base = {
      ok: true as const,
      exists: true as const,
      file: params.file,
      name: params.fileName,
      resolvedPath: params.isSubdir
        ? join(params.folder, NATIVE_CHAT_DELIVERABLES_SUBDIR, params.fileName)
        : join(params.folder, params.fileName),
      sizeBytes,
      extension,
      mimeKind: deliverableArtifactMimeKind(extension)
    }

    if (!textFormat || !params.includePreview) {
      return { ...base, previewable: textFormat, truncated: false }
    }
    const preview = await readBoundedTextPreview(
      handle,
      NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES,
      sizeBytes
    )
    return preview
      ? { ...base, previewable: true, truncated: preview.truncated, previewText: preview.text }
      : { ...base, previewable: false, truncated: false }
  } finally {
    await handle.close()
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
  const segments = file.split('/')
  const isSubdir = segments.length === 2
  const fileName = segments.at(-1)!
  const folderReal = await canonicalScratchDirectory(folder)
  const readFrom = (subdir: boolean) =>
    readContainedFromParent({
      folder,
      folderReal,
      file,
      fileName,
      isSubdir: subdir,
      includePreview
    })

  if (isSubdir) {
    return await readFrom(true)
  }
  try {
    return await readFrom(false)
  } catch (error) {
    if (!(error instanceof DeliverableReadRefusal) || error.refusal !== 'not_found') {
      throw error
    }
    // Bare filenames absent from scratch root fall back to contained `deliverables/<name>`.
    return await readFrom(true)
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
