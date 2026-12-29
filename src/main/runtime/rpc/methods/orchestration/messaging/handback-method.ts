import type { z } from 'zod'
import { HandBackParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { releaseCrossBotDispatchLeaseOnSettlement } from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import { getWatchdogLease } from '../../../../../bots/execution-surface-provisioner'
import { cancelSameSessionWatchdogTimers } from '../../../../../bots/execution-surface-session-fencing'
import { recordOrchestrationHandBack } from '../../../../orchestration/db/messages/helper-mailbox-hand-back'
import { freezeLeaseForAuthChallenge } from '../../../../orchestration/workers/turn-stops/auth-challenge-guard'
import { cancelRuntimeWatchdogLease } from '../../../../orchestration/workers/turn-stops/harness-rpc-activity-registry'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { recordReceiptBeforeNudge } from './mutation-replay-nudge'

export async function executeOrchestrationHandBack(
  runtime: {
    getOrchestrationDb(): OrchestrationDb
    notifyMessageArrived(to: string, type: string): void
  },
  params: z.infer<typeof HandBackParams>,
  recordMutationReceipt?: RpcContext['recordMutationReceipt']
) {
  const db = runtime.getOrchestrationDb()
  const result = recordOrchestrationHandBack(db, {
    askId: params.id,
    reason: params.reason,
    note: params.note,
    from: params.from
  })
  if (params.reason === 'auth_challenge' && result.leasePaused) {
    const pausedLease = getWatchdogLease(db, params.id)
    if (pausedLease) {
      cancelSameSessionWatchdogTimers(db, pausedLease)
    } else {
      cancelRuntimeWatchdogLease(db, params.id)
    }
    await freezeLeaseForAuthChallenge(db, {
      askId: params.id,
      reason: 'auth_challenge',
      channel: 'external_cli',
      detail: params.note
    })
  } else if (params.reason === 'misrouted' || params.reason === 'out_of_scope') {
    await releaseCrossBotDispatchLeaseOnSettlement(db, params.id)
  }
  if (result.coordinatorHandle) {
    const targetHandle = result.coordinatorHandle
    return recordReceiptBeforeNudge(recordMutationReceipt, result, () =>
      runtime.notifyMessageArrived(targetHandle, 'escalation')
    )
  }
  recordMutationReceipt?.(result)
  return result
}

export const ORCHESTRATION_HANDBACK_METHOD = defineOrchestrationMethod({
  name: 'orchestration.handback',
  permission: 'workspace',
  share: 'not-shared',
  params: HandBackParams,
  access: {
    kind: 'writes',
    caller: 'from',
    targets: { id: 'message', run: 'run' }
  },
  handler: (params, { runtime, recordMutationReceipt }) =>
    executeOrchestrationHandBack(runtime, params, recordMutationReceipt)
})
