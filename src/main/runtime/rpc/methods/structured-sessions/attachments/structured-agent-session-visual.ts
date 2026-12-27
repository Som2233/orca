import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
// Resolve readVisual scratch roots from host records; clients supply only session id/bare name.
// Older hosts lack the method (mobile may see forbidden); clients show unavailable.

import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  ReadVisualImageParams,
  ReadVisualParams,
  type AgentSessionReadVisualImageResult,
  type AgentSessionReadVisualResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import {
  ReadDeliverableArtifactParams,
  type AgentSessionReadDeliverableArtifactResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-deliverable-artifact-params'
import { remoteRpcContentBudget } from '../../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import { readNativeChatVisualFile } from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
import { readNativeChatVisualImageFile } from '../../../../../native-chat/conversation-files/native-chat-visual-image-read'
import { readNativeChatDeliverableArtifactFile } from '../../../../../native-chat/conversation-files/native-chat-deliverable-artifact-read'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { resolveChatScratchSelectorFolder } from '../../../../files/chat-scratch-file-root'
import { clearedInto } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'

// Room in a reply for its fields besides the image's base64.
const IMAGE_REPLY_FIELDS_BYTES = 512
// Bound fork and /clear lineage walks so deep or malformed chains cannot spin.
const MAX_FORK_LINEAGE_DEPTH = 16

const OWNER_ANCESTOR_SCOPES = new Set(['owner', 'runtime-paired', 'mobile'])
/** Fail-closed owner allowlist: only owner/paired-desktop/mobile callers walk fork or /clear lineage. */
const allowsForkAncestorFallback = (scope: RpcContext['callerScope']): boolean =>
  scope === undefined || OWNER_ANCESTOR_SCOPES.has(scope.kind)

/** The session's scratch folder, plus local fork and /clear lineage folders for owner callers only. */
async function visualFolders(
  ctx: RpcContext,
  sessionId: string,
  includeAncestors: boolean
): Promise<string[] | { ok: false; error: 'session_not_found' | 'unsupported_location' }> {
  const host = await requireInstalledStructuredHost(ctx)
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return { ok: false, error: 'session_not_found' }
  }
  // Only host-local structured sessions have scratch folders this process can read.
  if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID || record.location.wslDistro) {
    return { ok: false, error: 'unsupported_location' }
  }
  // The same state directory the chat host and its journal are opened in on this process.
  const stateDirectory = getProfileUserDataPath()
  const folders = [nativeChatScratchFolderFor(stateDirectory, sessionId)]
  if (!includeAncestors) {
    return folders
  }
  const visited = new Set<string>([sessionId])
  const queue: { id: string; record: typeof record }[] = [{ id: sessionId, record }]
  const enqueueLinked = (candidateId: string | null | undefined): void => {
    if (!candidateId || visited.has(candidateId) || folders.length >= MAX_FORK_LINEAGE_DEPTH) {
      return
    }
    visited.add(candidateId)
    const linked = host.deps.store.getConversation(candidateId)
    if (
      !linked ||
      linked.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      linked.location.wslDistro
    ) {
      return
    }
    folders.push(nativeChatScratchFolderFor(stateDirectory, candidateId))
    queue.push({ id: candidateId, record: linked })
  }

  for (let index = 0; index < queue.length && folders.length < MAX_FORK_LINEAGE_DEPTH; index += 1) {
    const current = queue[index]!
    const clearedPredecessors = host.deps.store.listClearedFrom?.(current.id)
    if (clearedPredecessors && clearedPredecessors.length > 0) {
      for (let i = clearedPredecessors.length - 1; i >= 0; i -= 1) {
        enqueueLinked(clearedPredecessors[i])
      }
    } else {
      enqueueLinked(host.deps.store.latestClearedFrom?.(current.id))
    }
    enqueueLinked(clearedInto(current.record))
    enqueueLinked(current.record.forkedFrom?.sessionId)
  }
  return folders
}

export const STRUCTURED_AGENT_SESSION_VISUAL_METHODS = [
  defineMethod({
    name: 'agentSession.readVisual',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadVisualParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualResult> => {
      const folders = await visualFolders(
        ctx,
        params.sessionId,
        allowsForkAncestorFallback(ctx.callerScope)
      )
      if (!Array.isArray(folders)) {
        return folders
      }
      let last: AgentSessionReadVisualResult = { ok: false, error: 'not_found' }
      for (const folder of folders) {
        last = await readNativeChatVisualFile(folder, params.file, params.knownRevision)
        if (last.ok || last.error !== 'not_found') {
          return last
        }
      }
      return last
    }
  }),
  defineMethod({
    name: 'agentSession.readVisualImage',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadVisualImageParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualImageResult> => {
      const resolved = params.sessionId
        ? await visualFolders(
            ctx,
            params.sessionId,
            allowsForkAncestorFallback(ctx.callerScope) && params.sharedCopy !== true
          )
        : ((await resolveChatScratchSelectorFolder(params.scratchFolder ?? '')) ?? {
            ok: false as const,
            error: 'session_not_found' as const
          })
      if (typeof resolved === 'object' && !Array.isArray(resolved)) {
        return resolved
      }
      const folders = Array.isArray(resolved) ? resolved : [resolved]
      // Remote replies are capped, so large images go in pages; local callers take one.
      const budget =
        ctx.clientKind && ctx.requestId ? remoteRpcContentBudget(ctx.requestId) : undefined
      const scratchOnly =
        params.sharedCopy === true ||
        (ctx.callerScope?.kind === 'bot-share' && !ctx.callerScope.workspaceTier)
      const windowBytes =
        budget === undefined ? undefined : Math.floor((budget - IMAGE_REPLY_FIELDS_BYTES) / 4) * 3
      const store = ctx.runtime.requireStore()
      const isAbsoluteSrc = /^(?:file:\/\/|[A-Za-z]:[\\/]|\/)/i.test(params.src)
      let last: AgentSessionReadVisualImageResult = { ok: false, error: 'not_found' }
      for (const folder of folders) {
        last = await readNativeChatVisualImageFile({
          ...params,
          folder,
          store,
          scratchOnly,
          windowBytes
        })
        if (last.ok || last.error !== 'not_found' || (isAbsoluteSrc && !scratchOnly)) {
          return last
        }
      }
      return last
    }
  }),
  defineMethod({
    name: 'agentSession.readDeliverableArtifact',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadDeliverableArtifactParams,
    handler: async (params, ctx): Promise<AgentSessionReadDeliverableArtifactResult> => {
      const folders = await visualFolders(
        ctx,
        params.sessionId,
        allowsForkAncestorFallback(ctx.callerScope)
      )
      if (!Array.isArray(folders)) {
        return folders
      }
      let last: AgentSessionReadDeliverableArtifactResult = { ok: false, error: 'not_found' }
      for (const folder of folders) {
        last = await readNativeChatDeliverableArtifactFile(folder, params.file, {
          includePreview: params.includePreview
        })
        if (last.ok || last.error !== 'not_found') {
          return last
        }
      }
      return last
    }
  })
]
