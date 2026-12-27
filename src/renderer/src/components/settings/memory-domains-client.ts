// Client helpers for MemoryDomainsSettingsSection (SRC-33 / SRC-37).
import type { DreamerMode, MemoryStatusResult } from '#shared/memory/three-domain-memory-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

const LOCAL_RUNTIME = { kind: 'local' } as const

export type MemoryDomainSummaryItem = {
  scope: string
  status: MemoryStatusResult
  historyCount: number
}

export type MemoryDomainsListResponse = {
  memoryRoot: string
  dreamerMode: DreamerMode
  dreamerModeUpdatedAt: string
  domains: MemoryDomainSummaryItem[]
}

export type DomainMemoryHistoryRowView = {
  snapshotId: string
  scopeKey: string
  batchId: string
  kind: 'dreamer' | 'undo'
  createdAt: number
  summary: string
  undoneSnapshotId?: string
}

export async function listMemoryDomainsClient(): Promise<MemoryDomainsListResponse> {
  return callRuntimeRpc<MemoryDomainsListResponse>(LOCAL_RUNTIME, 'memory.domains.list', {})
}

export async function setDreamerModeClient(mode: DreamerMode): Promise<{ mode: DreamerMode }> {
  return callRuntimeRpc<{ mode: DreamerMode }>(LOCAL_RUNTIME, 'memory.dreamer.mode.set', { mode })
}

export async function runDreamerNowClient(params?: {
  mode?: DreamerMode
  scopes?: string[]
  force?: boolean
}): Promise<{ status: string; batchId?: string; reason?: string }> {
  return callRuntimeRpc<{ status: string; batchId?: string; reason?: string }>(
    LOCAL_RUNTIME,
    'memory.dreamer.run',
    params ?? { force: true }
  )
}

export async function listDomainHistoryClient(
  scope: string
): Promise<{ scope: string; rows: DomainMemoryHistoryRowView[] }> {
  return callRuntimeRpc<{ scope: string; rows: DomainMemoryHistoryRowView[] }>(
    LOCAL_RUNTIME,
    'memory.history.list',
    { scope }
  )
}

export async function undoDomainHistoryClient(
  scope: string,
  snapshotId: string
): Promise<{ scopeKey: string; undoneSnapshotId: string; restoredFiles: string[] }> {
  return callRuntimeRpc<{ scopeKey: string; undoneSnapshotId: string; restoredFiles: string[] }>(
    LOCAL_RUNTIME,
    'memory.history.undo',
    { scope, snapshotId }
  )
}
