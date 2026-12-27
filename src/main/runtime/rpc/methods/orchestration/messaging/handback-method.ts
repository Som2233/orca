import { HandBackParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { recordOrchestrationHandBack } from '../../../../orchestration/db/messages/helper-mailbox-hand-back'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'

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
  handler: (params, { runtime, recordMutationReceipt }) => {
    const db = runtime.getOrchestrationDb()
    const result = recordOrchestrationHandBack(db, {
      askId: params.id,
      reason: params.reason,
      note: params.note
    })
    recordMutationReceipt?.(result)
    return result
  }
})
