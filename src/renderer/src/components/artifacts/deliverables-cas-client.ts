// Client helpers for SHA-256 CAS deliverable library (SRC-36).
import type {
  DeliverableArtifactExtension,
  DeliverableArtifactMimeKind
} from '#shared/native-chat/artifacts/deliverable-artifact-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

const LOCAL_RUNTIME = { kind: 'local' } as const

export type CasDeliverableDraftView = {
  sha256: string
  fileName: string
  title: string
  sizeBytes: number
  mimeKind: DeliverableArtifactMimeKind
  updatedAt: number
  resolvedPath: string
}

export type CasDeliverableItemView = {
  sha256: string
  fileName: string
  title: string
  summary: string | null
  sizeBytes: number
  extension: DeliverableArtifactExtension
  mimeKind: DeliverableArtifactMimeKind
  previewable: boolean
  updatedAt: number
  resolvedPath: string
  duplicateNames: string[]
  collapsedDrafts: CasDeliverableDraftView[]
}

export type CasDeliverableListResponse = {
  items: CasDeliverableItemView[]
  totalUniqueHashes: number
}

export type CasDeliverableReadResponse = {
  ok: true
  sha256: string
  fileName: string
  resolvedPath: string
  sizeBytes: number
  extension: DeliverableArtifactExtension
  mimeKind: DeliverableArtifactMimeKind
  previewable: boolean
  truncated: boolean
  previewText?: string
}

export async function listCasDeliverablesClient(params?: {
  query?: string
  limit?: number
}): Promise<CasDeliverableListResponse> {
  return callRuntimeRpc<CasDeliverableListResponse>(
    LOCAL_RUNTIME,
    'harness.deliverables.list',
    params ?? {}
  )
}

export async function readCasDeliverableClient(params: {
  sha256: string
  fileName: string
  includePreview?: boolean
}): Promise<CasDeliverableReadResponse> {
  return callRuntimeRpc<CasDeliverableReadResponse>(
    LOCAL_RUNTIME,
    'harness.deliverables.read',
    params
  )
}
