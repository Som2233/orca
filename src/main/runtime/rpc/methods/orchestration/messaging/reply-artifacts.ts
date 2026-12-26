// Validate and safely copy deliverable artifacts attached to `orchestration.reply`.

import { chmod, unlink } from 'node:fs/promises'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH,
  NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH,
  NATIVE_CHAT_DELIVERABLES_SUBDIR,
  type DeliverableArtifactMetadata
} from '../../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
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

export type ReplyArtifactInput = { path: string; title?: string; summary?: string }

/** Validate sender artifacts and copy them read-only into the recipient session's `deliverables/` folder. */
export async function stageReplyArtifacts(params: {
  artifacts: readonly ReplyArtifactInput[]
  recipientSessionId: string | null
  stateDirectory: string
  sourceBotName?: string | null
  maxCopyBytes?: number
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
        copySucceeded = true
      } finally {
        await dest.handle.close()
        if (!copySucceeded) {
          await unlink(dest.filePath).catch(() => {})
        }
      }
      await chmod(dest.filePath, 0o444).catch(() => {})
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
        ...(sourceBotName ? { sourceBotName } : {})
      })
    } finally {
      await sourceHandle.close()
    }
  }
  return staged
}

/** Resolve recipient session and sender bot name for `orchestration.reply`, then stage any `--artifact` files. */
export async function stageReplyArtifactsForRecipient(params: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  original: MessageRow
  recipient: { to: string; runId?: string }
  orchestrationCaller: OrchestrationEntryCaller | undefined
  artifacts: readonly ReplyArtifactInput[] | undefined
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
    stateDirectory: getProfileUserDataPath(),
    sourceBotName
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
