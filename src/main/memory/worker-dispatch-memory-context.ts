import type { CliExecutionMode } from '../../shared/bot-capabilities/bot-capabilities-types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import {
  BotCapabilityBundleStore,
  getRuntimeActiveCapabilityBundle
} from '../bot-capabilities/bot-capability-bundle-store'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { resolveFrozenWorkerMemoryBlock } from './context-assembler'
import { resolveScopeKey } from './scope-key-resolver'

type StoreRepoLike = {
  id: string
  displayName?: string | null
  path?: string | null
}

type StoreBotLike = {
  id: string
  folderWorkspaceId?: string | null
  chatSessionId?: string | null
}

type WorkerDispatchMemoryRuntime = {
  requireStore?: () => {
    getRepo?: (repoId: string) => StoreRepoLike | undefined
    getRepos?: () => readonly StoreRepoLike[]
    getBots?: () => readonly StoreBotLike[]
    getSettings?: () => unknown
  }
  bots?: { list?: () => readonly StoreBotLike[] }
  getOrchestrationDispatchAuthority?: (
    handle: string
  ) => { worktreeId?: string | null; paneKey?: string | null } | null
  showTerminal?: (handle: string) => Promise<{ worktreeId?: string | null }>
}

export type ResolveWorkerDispatchMemoryContextInput = {
  runtime?: WorkerDispatchMemoryRuntime | null
  db?: OrchestrationDb | null
  worktreeId?: string | null
  worktreeSelector?: string | null
  repoId?: string | null
  repoSelector?: string | null
  repoPath?: string | null
  callerSession?: {
    workspaceId?: string | null
    sessionId?: string | null
    orcaSessionId?: string | null
  } | null
  coordinatorHandle?: string | null
  workerHandle?: string | null
  explicitPointers?: readonly string[]
  memoryRoot?: string
}

export type WorkerDispatchMemoryContext = {
  scopeKey: string | null
  scopeMemoryBlock: string | null
  cliMode: CliExecutionMode | undefined
}

function stripSessionAddressPrefix(handle: string | null | undefined): string | null {
  const trimmed = handle?.trim()
  if (!trimmed) {
    return null
  }
  return trimmed.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? trimmed.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : trimmed
}

function listRuntimeBots(
  runtime: WorkerDispatchMemoryRuntime | null | undefined
): readonly StoreBotLike[] {
  try {
    return runtime?.requireStore?.()?.getBots?.() ?? runtime?.bots?.list?.() ?? []
  } catch {
    return runtime?.bots?.list?.() ?? []
  }
}

function readRuntimeRepo(
  runtime: WorkerDispatchMemoryRuntime | null | undefined,
  repoIdOrSelector: string | null | undefined
): StoreRepoLike | undefined {
  const key = repoIdOrSelector?.trim()
  if (!key) {
    return undefined
  }
  try {
    const store = runtime?.requireStore?.()
    const direct = store?.getRepo?.(key)
    if (direct) {
      return direct
    }
    const lower = key.toLowerCase()
    return store
      ?.getRepos?.()
      .find(
        (repo) =>
          repo.id === key ||
          repo.displayName?.toLowerCase() === lower ||
          repo.path?.toLowerCase() === lower
      )
  } catch {
    return undefined
  }
}

function matchBotIdByWorkspace(
  bots: readonly StoreBotLike[],
  workspaceId: string | null | undefined
): string | null {
  const normalized = workspaceId?.trim()
  if (!normalized) {
    return null
  }
  for (const bot of bots) {
    if (!bot.folderWorkspaceId) {
      continue
    }
    if (
      bot.folderWorkspaceId === normalized ||
      folderWorkspaceKey(bot.folderWorkspaceId) === normalized
    ) {
      return bot.id
    }
  }
  return null
}

function matchBotIdByHandle(
  bots: readonly StoreBotLike[],
  runtime: WorkerDispatchMemoryRuntime | null | undefined,
  handle: string | null | undefined
): string | null {
  const sessionId = stripSessionAddressPrefix(handle)
  if (sessionId) {
    const byChat = bots.find((bot) => bot.chatSessionId === sessionId)
    if (byChat) {
      return byChat.id
    }
  }
  const trimmed = handle?.trim()
  if (trimmed && runtime?.getOrchestrationDispatchAuthority) {
    const worktreeId = runtime.getOrchestrationDispatchAuthority(trimmed)?.worktreeId
    const byWorktree = matchBotIdByWorkspace(bots, worktreeId)
    if (byWorktree) {
      return byWorktree
    }
  }
  return null
}

function resolveWorkerDispatchCliMode(
  input: ResolveWorkerDispatchMemoryContextInput
): CliExecutionMode | undefined {
  const bots = listRuntimeBots(input.runtime)
  const candidates = [
    matchBotIdByHandle(bots, input.runtime, input.workerHandle),
    matchBotIdByWorkspace(bots, input.worktreeId),
    matchBotIdByWorkspace(bots, input.callerSession?.workspaceId),
    matchBotIdByHandle(bots, input.runtime, input.callerSession?.orcaSessionId),
    matchBotIdByHandle(bots, input.runtime, input.callerSession?.sessionId),
    matchBotIdByHandle(bots, input.runtime, input.coordinatorHandle)
  ]
  const bundleStore = input.db ? new BotCapabilityBundleStore(input.db) : null
  const seen = new Set<string>()
  for (const botId of candidates) {
    if (!botId || seen.has(botId)) {
      continue
    }
    seen.add(botId)
    const active = bundleStore?.getActiveBundle(botId) ?? getRuntimeActiveCapabilityBundle(botId)
    if (active) {
      return active.toolkit.cliMode
    }
  }
  return undefined
}

async function resolveWorktreeIdFromHandle(
  runtime: WorkerDispatchMemoryRuntime | null | undefined,
  handle: string | null | undefined
): Promise<string | null> {
  const trimmed = handle?.trim()
  if (!trimmed || !runtime) {
    return null
  }
  const fromAuthority = runtime.getOrchestrationDispatchAuthority?.(trimmed)?.worktreeId ?? null
  if (fromAuthority) {
    return fromAuthority
  }
  if (!trimmed.startsWith(ORCA_SESSION_ADDRESS_PREFIX) && runtime.showTerminal) {
    const shown = await runtime.showTerminal(trimmed).catch(() => null)
    return shown?.worktreeId ?? null
  }
  return null
}

function parseSelectorTarget(selector: string | null | undefined): {
  worktreeId?: string
  repoPath?: string
  repoSelector?: string
} {
  const trimmed = selector?.trim()
  if (!trimmed || trimmed === 'current' || trimmed === 'new-child' || trimmed === 'new-top-level') {
    return {}
  }
  if (trimmed.startsWith('id:')) {
    return { worktreeId: trimmed.slice(3) }
  }
  if (trimmed.startsWith('path:')) {
    return { repoPath: trimmed.slice(5) }
  }
  if (trimmed.includes('::')) {
    return { worktreeId: trimmed }
  }
  return { repoSelector: trimmed }
}

/**
 * Resolves frozen worker `scopeMemoryBlock` and SQLite-backed `cliMode` for local and remote
 * worker dispatches without mutating any caller or session state.
 */
export async function resolveWorkerDispatchMemoryContext(
  input: ResolveWorkerDispatchMemoryContextInput
): Promise<WorkerDispatchMemoryContext> {
  const cliMode = resolveWorkerDispatchCliMode(input)
  const selectorTarget = parseSelectorTarget(input.worktreeSelector)
  let worktreeId = input.worktreeId?.trim() || selectorTarget.worktreeId || null
  let repoPath = input.repoPath?.trim() || selectorTarget.repoPath || null
  let repoId = input.repoId?.trim() || null
  let repoName: string | null = null

  if (!worktreeId && !repoPath && !repoId && !input.repoSelector) {
    worktreeId =
      input.callerSession?.workspaceId?.trim() ||
      (await resolveWorktreeIdFromHandle(input.runtime, input.workerHandle)) ||
      (await resolveWorktreeIdFromHandle(input.runtime, input.coordinatorHandle))
  }

  if (worktreeId) {
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (parsed) {
      repoId = repoId ?? parsed.repoId
      repoPath = repoPath ?? parsed.worktreePath
    }
  }

  const repoSelector = input.repoSelector?.trim() || selectorTarget.repoSelector || null
  const repoRecord =
    readRuntimeRepo(input.runtime, repoId) ?? readRuntimeRepo(input.runtime, repoSelector)
  if (repoRecord) {
    repoId = repoRecord.id
    repoName = repoRecord.displayName ?? repoRecord.id
    repoPath = repoPath ?? repoRecord.path ?? null
  } else if (!repoId && !repoPath && repoSelector) {
    repoId = repoSelector
    repoName = repoSelector
  }

  if (!repoId && !repoPath && !repoName) {
    return { scopeKey: null, scopeMemoryBlock: null, cliMode }
  }

  const scopeKey = await resolveScopeKey({
    repoId,
    repoName,
    repoPath,
    memoryRoot: input.memoryRoot
  }).catch(() => null)
  const scopeMemoryBlock = await resolveFrozenWorkerMemoryBlock({
    roleView: 'worker',
    scopeKey,
    memoryRoot: input.memoryRoot,
    explicitPointers: input.explicitPointers
  }).catch(() => null)

  return { scopeKey, scopeMemoryBlock, cliMode }
}
