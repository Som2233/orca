import type { CliExecutionMode } from '../../../../shared/bot-capabilities/bot-capabilities-types'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { WorkerStartInput } from '../../rpc/methods/orchestration/worker/start/worker-start-input'
import type { WorkerStartMutation } from '../../rpc/methods/orchestration/worker/start/worker-start-mutation'

export type FederatedWorkerStartRequest = {
  params: WorkerStartInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  /** Called only once preflight passes, so a refused start binds no new Run. */
  bindRunId: () => string
  task?: { id: string; spec: string; status: string }
  taskDeps: string[] | undefined
  orchestrationMutation?: WorkerStartMutation
  /** The coordinator's resolved session, when it is one; recorded as the Dispatch creator. */
  callerSession?: OrchestrationEntryCaller
  /** Who the call came from (`startingDispatchCreator`): whose work this worker is. */
  callerScope?: RpcCallerScope
  /** Optional three-domain memory root override for isolated tests. */
  memoryRoot?: string
}

export function buildFederatedAttachStartPayload(input: {
  runId: string
  dispatchId: string
  taskId: string
  taskSpec: string
  taskDisplayName?: string | null
  depth: number
  protocolVersion: 1 | 2 | 3
  worktree: string
  createsWorktree: boolean
  parentFields: Record<string, unknown>
  params: WorkerStartInput
  setupSource: 'explicit_request' | 'orchestration_default'
  model: string | undefined
  effort: string | undefined
  readinessTimeoutMs: number
  scopeMemoryBlock?: string | null
  cliMode?: CliExecutionMode
}) {
  const { params } = input
  return {
    runId: input.runId,
    dispatchId: input.dispatchId,
    taskId: input.taskId,
    taskSpec: input.taskSpec,
    ...(input.taskDisplayName ? { taskDisplayName: input.taskDisplayName } : {}),
    depth: input.depth,
    protocolVersion: input.protocolVersion,
    worktree: input.createsWorktree ? 'new-top-level' : input.worktree,
    ...input.parentFields,
    name: params.name,
    repo: params.repo,
    baseBranch: params.baseBranch,
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    setup: input.createsWorktree ? params.setup : undefined,
    setupSource: input.createsWorktree ? input.setupSource : undefined,
    terminal: params.terminal,
    agent: params.agent,
    model: input.model,
    effort: input.effort,
    timeoutMs: input.readinessTimeoutMs,
    devMode: params.devMode,
    ...(input.scopeMemoryBlock ? { scopeMemoryBlock: input.scopeMemoryBlock } : {}),
    ...(input.cliMode !== undefined ? { cliMode: input.cliMode } : {})
  }
}

export function workerFederationProtocol(capabilities: RuntimeStatus['capabilities']) {
  const supportsControlMail = capabilities?.includes(
    ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY
  )
  return supportsControlMail &&
    capabilities?.includes(ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY)
    ? ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
    : supportsControlMail
      ? ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION
      : 1
}
