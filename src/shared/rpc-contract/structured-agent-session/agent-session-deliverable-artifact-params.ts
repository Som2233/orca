import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type {
  DeliverableArtifactExtension,
  DeliverableArtifactMimeKind
} from '../../native-chat/artifacts/deliverable-artifact-types'
import { isSafeDeliverableArtifactPath } from '../../native-chat/artifacts/native-chat-deliverable-artifact-directive'
import { SessionId } from './structured-agent-session-identifiers'

export const ReadDeliverableArtifactParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      file: z.string().refine(isSafeDeliverableArtifactPath, 'Invalid deliverable artifact path'),
      includePreview: z.boolean().optional()
    })
    .strict()
)

export const AGENT_SESSION_DELIVERABLE_ARTIFACT_READ_ERRORS = [
  'session_not_found',
  'unsupported_location',
  'not_found',
  'not_a_file',
  'outside_folder'
] as const

export type AgentSessionDeliverableArtifactReadError =
  (typeof AGENT_SESSION_DELIVERABLE_ARTIFACT_READ_ERRORS)[number]

export type AgentSessionReadDeliverableArtifactResult =
  | {
      ok: true
      exists: true
      file: string
      name: string
      resolvedPath: string
      sizeBytes: number
      extension: DeliverableArtifactExtension
      mimeKind: DeliverableArtifactMimeKind
      previewable: boolean
      truncated: boolean
      previewText?: string
    }
  | { ok: false; error: AgentSessionDeliverableArtifactReadError }
