// Validate and safely copy deliverable artifacts attached to `orchestration.reply`.

import { chmod, copyFile, lstat, mkdir, realpath, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  DELIVERABLES_CAS_DIR_NAME,
  NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH,
  NATIVE_CHAT_DELIVERABLES_SUBDIR,
  type DeliverableArtifactMetadata
} from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botRequestRecord } from './bot-request-record'
import {
  MAX_REPLY_ARTIFACT_BYTES,
  copyFileBounded,
  ensureDeliverablesDirectory,
  openUniqueDestinationFile,
  openValidatedSourceArtifact
} from './reply-artifact-copy'
import {
  clipArtifactText,
  extractMarkdownArtifactMetadata,
  sanitizeDeliverableFileName
} from './reply-artifact-metadata'

export { MAX_REPLY_ARTIFACT_BYTES, extractMarkdownArtifactMetadata, sanitizeDeliverableFileName }
export {
  formatReplyArtifactManifest,
  readPayloadDeliverableArtifacts
} from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-manifest'

export const MAX_REPLY_ARTIFACTS = 10
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/

export type ReplyArtifactInput = { path: string; title?: string; summary?: string }

/**
 * Dual-anchors a verified deliverable into `<userData>/deliverables-cas/<sha256>/<sanitizedName>`
 * so ephemeral Track 3/4 chat cleanup never loses verified deliverables.
 */
export async function anchorVerifiedArtifactToCas(params: {
  sourcePath: string
  sha256: string
  sanitizedName: string
  userDataPath?: string
}): Promise<{ casPath: string; sha256: string; fileName: string }> {
  if (!SHA256_HEX_PATTERN.test(params.sha256)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Artifact sha256 must be a 64-char hex digest.'
    )
  }
  const { stem, extension } = sanitizeDeliverableFileName(basename(params.sanitizedName))
  const fileName = `${stem}${extension}`
  const userDataPath = params.userDataPath ?? getProfileUserDataPath()
  const casRoot = join(userDataPath, DELIVERABLES_CAS_DIR_NAME)
  await mkdir(casRoot, { recursive: true, mode: 0o700 })
  const casRootStat = await lstat(casRoot)
  if (casRootStat.isSymbolicLink() || !casRootStat.isDirectory()) {
    throw new OrchestrationError('invalid_argument', 'deliverables-cas root cannot be a symlink.')
  }
  const casRootReal = await realpath(casRoot)
  const hashDir = join(casRootReal, params.sha256)
  await mkdir(hashDir, { recursive: true, mode: 0o700 })
  const hashDirStat = await lstat(hashDir)
  if (hashDirStat.isSymbolicLink() || !hashDirStat.isDirectory()) {
    throw new OrchestrationError('invalid_argument', 'CAS hash directory cannot be a symlink.')
  }
  const hashDirReal = await realpath(hashDir)
  if (dirname(hashDirReal) !== casRootReal) {
    throw new OrchestrationError('invalid_argument', 'CAS directory failed containment check.')
  }
  const casPath = join(hashDirReal, fileName)
  const existing = await lstat(casPath).catch(() => null)
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new OrchestrationError('invalid_argument', 'Existing CAS entry is not a regular file.')
    }
    return { casPath, sha256: params.sha256, fileName }
  }
  const tempPath = join(hashDirReal, `.tmp-${randomUUID().replace(/-/g, '').slice(0, 12)}`)
  try {
    await copyFile(params.sourcePath, tempPath)
    await chmod(tempPath, 0o444).catch(() => {})
    await rename(tempPath, casPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    const raced = await lstat(casPath).catch(() => null)
    if (!raced || !raced.isFile()) {
      throw error
    }
  }
  return { casPath, sha256: params.sha256, fileName }
}

/** Validate sender artifacts and copy them read-only into the recipient session's `deliverables/` folder. */
export async function stageReplyArtifacts(params: {
  artifacts: readonly ReplyArtifactInput[]
  recipientSessionId: string | null
  stateDirectory: string
  sourceBotName?: string | null
  maxCopyBytes?: number
  /** When false, caller defers CAS anchoring until after Step 1 verification probes pass (SRC-15/19). */
  anchorToCas?: boolean
}): Promise<DeliverableArtifactMetadata[]> {
  if (params.artifacts.length === 0) {
    return []
  }
  if (params.artifacts.length > MAX_REPLY_ARTIFACTS) {
    throw new OrchestrationError(
      'invalid_argument',
      `At most ${MAX_REPLY_ARTIFACTS} deliverable artifacts can be attached to a single reply.`
    )
  }
  if (!params.recipientSessionId) {
    throw new OrchestrationError(
      'invalid_argument',
      'Cannot attach deliverable artifacts because the recipient does not have a chat session.'
    )
  }
  const deliverablesDir = await ensureDeliverablesDirectory(
    params.stateDirectory,
    params.recipientSessionId
  )
  const staged: DeliverableArtifactMetadata[] = []
  const sourceBotName = params.sourceBotName?.trim() || undefined

  for (const item of params.artifacts) {
    const {
      handle: sourceHandle,
      extension,
      baseName
    } = await openValidatedSourceArtifact(item.path)
    try {
      const { stem, extension: normalizedExt } = sanitizeDeliverableFileName(baseName)
      const dest = await openUniqueDestinationFile(deliverablesDir, stem, normalizedExt)
      const isMarkdown = extension === '.md' || extension === '.markdown'
      let sizeBytes = 0
      let markdownPrefix = ''
      let sha256 = ''
      let copySucceeded = false
      try {
        const copied = await copyFileBounded(
          sourceHandle,
          dest.handle,
          isMarkdown,
          params.maxCopyBytes
        )
        sizeBytes = copied.sizeBytes
        markdownPrefix = copied.markdownPrefix
        sha256 = copied.sha256
        copySucceeded = true
      } finally {
        await dest.handle.close()
        if (!copySucceeded) {
          await unlink(dest.filePath).catch(() => {})
        }
      }
      await chmod(dest.filePath, 0o444).catch(() => {})
      if (params.anchorToCas !== false) {
        await anchorVerifiedArtifactToCas({
          sourcePath: dest.filePath,
          sha256,
          sanitizedName: dest.fileName,
          userDataPath: params.stateDirectory
        })
      }
      const inferred = isMarkdown ? extractMarkdownArtifactMetadata(markdownPrefix) : {}
      const title = item.title?.trim()
        ? clipArtifactText(item.title, NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH)
        : (inferred.title ?? clipArtifactText(baseName, NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH))
      const summary = item.summary?.trim()
        ? clipArtifactText(item.summary, NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH)
        : inferred.summary
      staged.push({
        file: `${NATIVE_CHAT_DELIVERABLES_SUBDIR}/${dest.fileName}`,
        name: dest.fileName,
        ...(title ? { title } : {}),
        ...(summary ? { summary } : {}),
        sizeBytes,
        sha256,
        ...(sourceBotName ? { sourceBotName } : {})
      })
    } finally {
      await sourceHandle.close()
    }
  }
  return staged
}

/** Anchors staged deliverables into `<userData>/deliverables-cas/` only after Step 1 probes pass. */
export async function anchorStagedReplyArtifactsToCas(params: {
  stagedArtifacts: readonly DeliverableArtifactMetadata[]
  recipientSessionId: string | null
  stateDirectory?: string
}): Promise<void> {
  if (params.stagedArtifacts.length === 0 || !params.recipientSessionId) {
    return
  }
  const stateDirectory = params.stateDirectory ?? getProfileUserDataPath()
  const scratchDir = nativeChatScratchFolderFor(stateDirectory, params.recipientSessionId)
  for (const artifact of params.stagedArtifacts) {
    if (!artifact.sha256) {
      continue
    }
    await anchorVerifiedArtifactToCas({
      sourcePath: join(scratchDir, artifact.file),
      sha256: artifact.sha256,
      sanitizedName: artifact.name,
      userDataPath: stateDirectory
    })
  }
}

/** Removes staged deliverables when Step 1 verification rejects them before CAS anchoring. */
export async function cleanupUnverifiedStagedArtifacts(params: {
  stagedArtifacts: readonly DeliverableArtifactMetadata[]
  recipientSessionId: string | null
  stateDirectory?: string
}): Promise<void> {
  if (params.stagedArtifacts.length === 0 || !params.recipientSessionId) {
    return
  }
  const stateDirectory = params.stateDirectory ?? getProfileUserDataPath()
  const scratchDir = nativeChatScratchFolderFor(stateDirectory, params.recipientSessionId)
  for (const artifact of params.stagedArtifacts) {
    await unlink(join(scratchDir, artifact.file)).catch(() => {})
  }
}

/** Resolve recipient session and sender bot name for `orchestration.reply`, then stage any `--artifact` files. */
export async function stageReplyArtifactsForRecipient(params: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  recipient: { to: string; runId?: string }
  orchestrationCaller: OrchestrationEntryCaller | undefined
  artifacts: readonly ReplyArtifactInput[] | undefined
  anchorToCas?: boolean
  stateDirectory?: string
}): Promise<DeliverableArtifactMetadata[]> {
  if (!params.artifacts || params.artifacts.length === 0) {
    return []
  }
  const callerSessionId = sessionCallerOf(params.orchestrationCaller)?.sessionId
  const recipientSessionId =
    parseOrcaSessionAddress(params.recipient.to) ??
    (params.recipient.runId
      ? (params.db.getRun(params.recipient.runId)?.coordinator_orca_session_id ?? null)
      : null)
  const sourceBotName =
    (callerSessionId ? botOfSession(params.runtime.bots, callerSessionId)?.name : undefined) ??
    botRequestRecord(params.db, params.original.id)?.toBotName ??
    null
  return stageReplyArtifacts({
    artifacts: params.artifacts,
    recipientSessionId,
    stateDirectory: params.stateDirectory ?? getProfileUserDataPath(),
    sourceBotName,
    anchorToCas: params.anchorToCas
  })
}

/** Fail explicitly when `--artifact` is passed to a reply route that does not support staging. */
export function rejectUnsupportedReplyArtifacts(
  artifacts: readonly ReplyArtifactInput[] | undefined,
  route: 'helper' | 'run' | 'peer' | 'remote'
): void {
  if (!artifacts || artifacts.length === 0) {
    return
  }
  const routeLabel =
    route === 'peer'
      ? 'cross-server peer mail'
      : route === 'remote'
        ? 'remote run'
        : `${route} question`
  throw new OrchestrationError(
    'invalid_argument',
    `--artifact attachments are not supported on ${routeLabel} replies. No reply was sent.`,
    { effectsApplied: false }
  )
}
