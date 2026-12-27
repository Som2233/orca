// Harness control-plane RPC methods: security approvals, host outbox, and global composing state (SRC-24/25).
import {
  HarnessApprovalsDecideParams,
  HarnessApprovalsListParams,
  HarnessAttentionReportComposingParams,
  HarnessOutboxSubmitParams
} from '#shared/rpc-contract/harness-params'
import { submitOutboxSendIntent } from '../../../../notifications/host-outbox-dispatcher'
import { updateGlobalComposingState } from '../../../../notifications/global-composing-focus-state'
import { getInstalledHostOutboxDispatcher } from '../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { defineMethod, notShared } from '../../core'
import {
  assertHighAssuranceApprovalCaller,
  decideSecurityApprovalRpc,
  listSecurityApprovalsRpc
} from './security-approval-methods'

export const HARNESS_RPC_METHODS = [
  defineMethod({
    name: 'harness.approvals.list',
    ...notShared('workspace'),
    params: HarnessApprovalsListParams,
    handler: async (params, context) => ({
      approvals: listSecurityApprovalsRpc(context.runtime.getOrchestrationDb(), params)
    })
  }),
  defineMethod({
    name: 'harness.approvals.decide',
    ...notShared('workspace'),
    params: HarnessApprovalsDecideParams,
    handler: async (params, context) =>
      decideSecurityApprovalRpc(context.runtime.getOrchestrationDb(), params, context)
  }),
  defineMethod({
    name: 'harness.outbox.submit',
    ...notShared('workspace'),
    params: HarnessOutboxSubmitParams,
    handler: async (params, context) => {
      const db = context.runtime.getOrchestrationDb()
      const input = {
        proposerSessionId: params.proposerSessionId,
        targetChannelAnchor: params.targetChannelAnchor,
        severity: params.severity,
        renderedBody: params.renderedBody,
        taintedExternal: params.taintedExternal,
        m3GrantToken: params.m3GrantToken,
        dispatchId: params.dispatchId,
        targetBot: params.targetBot
      }
      const installed = getInstalledHostOutboxDispatcher(db)
      return installed ? installed.submit(input) : submitOutboxSendIntent(db, input)
    }
  }),
  defineMethod({
    name: 'harness.attention.reportComposing',
    ...notShared('workspace'),
    params: HarnessAttentionReportComposingParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return { state: updateGlobalComposingState(params) }
    }
  })
]
