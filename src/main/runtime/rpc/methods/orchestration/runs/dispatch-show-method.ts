import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { DispatchShowParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { resolveWorkerDispatchMemoryContext } from '../../../../../memory/worker-dispatch-memory-context'
import { orcaSessionIdOrHandle } from '../../../../orchestration/addressing/orchestration-party'
import { parseDispatchBriefContext } from '../../../../orchestration/db/dispatch-context/dispatch-brief'
import { currentRemoteAttempt } from '../../../../orchestration/db/remote-owned/remote-placements'
import { remoteWorkerShow } from '../../../../orchestration/federation/remote-owned/remote-owned-reads'
import { localOrchestrationCliCommand } from '../../../../orchestration/workers/launch/orchestration-cli-command'
import { buildDispatchPreamble } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'

export const ORCHESTRATION_DISPATCH_SHOW_METHOD = defineOrchestrationMethod({
  name: 'orchestration.dispatchShow',
  permission: 'workspace',
  share: 'not-shared',
  params: DispatchShowParams,
  access: { kind: 'reads', targets: { task: 'task' } },
  handler: async (params, { runtime }) => {
    const db = runtime.getOrchestrationDb()
    if (!params.task) {
      throw new Error('Missing --task')
    }
    // A paired retry can supersede a failed local dispatch. Preamble previews stay local.
    const remote = !params.preamble && currentRemoteAttempt(db, params.task)
    if (remote) {
      const { dispatch } = await remoteWorkerShow(runtime, remote)
      return { dispatch }
    }
    const ctx = db.getDispatchContext(params.task)

    // Why: the preamble is derived from the current task spec, so it can be regenerated deterministically even after dispatch completes.
    if (params.preamble) {
      const task = db.getTask(params.task)
      if (!task) {
        throw new Error(`Task not found: ${params.task}`)
      }
      const workerHandle = ctx?.assignee_handle ?? 'worker'
      // Only a pre-dispatch preview may use the inspecting caller as a stand-in.
      const coordinatorHandle = ctx?.creator_orca_session_id
        ? formatOrcaSessionAddress(ctx.creator_orca_session_id)
        : orcaSessionIdOrHandle((ctx ? ctx.creator_handle : params.from) ?? 'coordinator', db)
      const storedBrief = parseDispatchBriefContext(ctx?.brief_context)
      const dispatchMemory =
        storedBrief?.scopeMemoryBlock !== undefined || storedBrief?.cliMode !== undefined
          ? { scopeMemoryBlock: storedBrief.scopeMemoryBlock ?? null, cliMode: storedBrief.cliMode }
          : await resolveWorkerDispatchMemoryContext({
              runtime,
              db,
              coordinatorHandle,
              workerHandle: ctx?.assignee_handle
            })
      const preamble = buildDispatchPreamble({
        taskId: task.id,
        // Use the real Dispatch id for matching previews; use a placeholder before dispatch.
        dispatchId: ctx?.id ?? 'ctx_preview',
        canDispatchSubWorkers: (ctx?.depth ?? 1) < runtime.getNestedWorkerMaxDepth(),
        taskSpec: task.spec,
        coordinatorHandle,
        workerHandle: orcaSessionIdOrHandle(workerHandle, db),
        devMode: params.devMode,
        ...(dispatchMemory.scopeMemoryBlock
          ? { scopeMemoryBlock: dispatchMemory.scopeMemoryBlock }
          : {}),
        ...(dispatchMemory.cliMode !== undefined ? { cliMode: dispatchMemory.cliMode } : {}),
        ...(ctx
          ? runtime.getTerminalOrchestrationCliTarget(workerHandle)
          : { cliCommand: localOrchestrationCliCommand() })
      })
      return { dispatch: ctx ?? null, preamble }
    }

    return { dispatch: ctx ?? null }
  }
})
