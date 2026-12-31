// Harness control-plane RPC methods: security approvals, host outbox, and global composing state (SRC-24/25).
import {
  HarnessApprovalsDecideParams,
  HarnessApprovalsListParams,
  HarnessAttentionReportComposingParams,
  HarnessConsoleRotateContextParams,
  HarnessConsoleStatusParams,
  HarnessDeliverablesListParams,
  HarnessDeliverablesReadParams,
  HarnessInboxSnapshotParams,
  HarnessOutboxResolveParams,
  HarnessOutboxSubmitParams,
  HarnessProgramsListParams,
  HarnessProgramsTransitionPhaseParams,
  HarnessSupervisorSnapshotParams
} from '#shared/rpc-contract/harness-params'
import { submitOutboxSendIntent } from '../../../../notifications/host-outbox-dispatcher'
import { updateGlobalComposingState } from '../../../../notifications/global-composing-focus-state'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { getInstalledHostOutboxDispatcher } from '../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'
import { errorMessage } from '#shared/errors/error-message'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../core'
import { resolveSessionCallerToken } from '../../dispatch/caller-session-token-registry'
import { listCasDeliverables, readCasDeliverable } from './deliverables-cas-store'
import {
  assertHighAssuranceApprovalCaller,
  decideSecurityApprovalRpc,
  listSecurityApprovalsRpc
} from './security-approval-methods'
import { readHarnessInboxSnapshot, resolveOutboxIntentRpc } from './inbox-hub-rpc'
import {
  readLongTermProgramsList,
  transitionLongTermProgramPhaseRpc
} from './longterm-programs-rpc'
import { readPrimaryConsoleStatus, rotatePrimaryContextRpc } from './primary-console-rpc'
import { readQuietSupervisorSnapshot } from './supervisor-snapshot'

function isLeaseTaintedExternal(
  db: OrchestrationDb,
  proposerSessionId: string,
  dispatchId?: string | null
): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 AS tainted FROM cross_bot_watchdog_leases
       WHERE tainted_external = 1
         AND state IN ('active', 'nudged', 'paused_auth_challenge')
         AND (
           orca_session_id = ?
           OR target_chat_id = ?
           OR (? IS NOT NULL AND dispatch_id = ?)
         )
       LIMIT 1`
    )
    .get(proposerSessionId, proposerSessionId, dispatchId ?? null, dispatchId ?? null)
  return Boolean(row)
}

export function resolveAuthenticatedOutboxCaller(
  db: OrchestrationDb,
  params: {
    proposerSessionId: string
    taintedExternal?: boolean
    dispatchId?: string
    targetBot?: string
  },
  context: Pick<RpcContext, 'caller' | 'orchestrationCaller' | 'sessionCallerToken'>
): {
  proposerSessionId: string
  taintedExternal: boolean
  dispatchId: string | undefined
  targetBot: string | undefined
} {
  const rawToken = context.sessionCallerToken?.trim()
  const tokenBinding = rawToken ? resolveSessionCallerToken(rawToken) : null
  if (rawToken && !tokenBinding) {
    throw new OrchestrationError(
      'invalid_caller_token',
      'Orca session caller token is invalid or has been revoked.'
    )
  }
  const authenticatedSessionId =
    tokenBinding?.orcaSessionId ?? sessionCallerOf(context.orchestrationCaller)?.sessionId ?? null
  if (isAgentRpcCaller(context.caller) && !authenticatedSessionId) {
    throw new OrchestrationError(
      'invalid_caller_token',
      'Authenticated caller session token or orchestration caller is required for harness.outbox.submit.'
    )
  }
  const proposerSessionId = authenticatedSessionId ?? params.proposerSessionId
  const dispatchId = tokenBinding?.dispatchId ?? params.dispatchId
  const targetBot = tokenBinding?.botId ?? params.targetBot
  const taintedExternal =
    isLeaseTaintedExternal(db, proposerSessionId, dispatchId) || params.taintedExternal === true
  return { proposerSessionId, taintedExternal, dispatchId, targetBot }
}

export const HARNESS_RPC_METHODS = [
  defineMethod({
    name: 'harness.approvals.list',
    ...notShared('workspace'),
    params: HarnessApprovalsListParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return {
        approvals: listSecurityApprovalsRpc(context.runtime.getOrchestrationDb(), params)
      }
    }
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
      const caller = resolveAuthenticatedOutboxCaller(db, params, context)
      const input = {
        proposerSessionId: caller.proposerSessionId,
        targetChannelAnchor: params.targetChannelAnchor,
        severity: params.severity,
        renderedBody: params.renderedBody,
        taintedExternal: caller.taintedExternal,
        m3GrantToken: params.m3GrantToken,
        dispatchId: caller.dispatchId,
        targetBot: caller.targetBot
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
  }),
  defineMethod({
    name: 'harness.supervisor.snapshot',
    ...notShared('workspace'),
    params: HarnessSupervisorSnapshotParams,
    handler: async (_params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return readQuietSupervisorSnapshot(context.runtime.getOrchestrationDb())
    }
  }),
  defineMethod({
    name: 'harness.deliverables.list',
    ...notShared('workspace'),
    params: HarnessDeliverablesListParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return listCasDeliverables(params ?? {})
    }
  }),
  defineMethod({
    name: 'harness.deliverables.read',
    ...notShared('workspace'),
    params: HarnessDeliverablesReadParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      try {
        return await readCasDeliverable(params)
      } catch (error) {
        throw new InvalidArgumentError(errorMessage(error))
      }
    }
  }),
  defineMethod({
    name: 'harness.console.status',
    ...notShared('workspace'),
    params: HarnessConsoleStatusParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return readPrimaryConsoleStatus(context.runtime.getOrchestrationDb(), null, params)
    }
  }),
  defineMethod({
    name: 'harness.console.rotateContext',
    ...notShared('workspace'),
    params: HarnessConsoleRotateContextParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return rotatePrimaryContextRpc(null, params, context.runtime.getOrchestrationDb())
    }
  }),
  defineMethod({
    name: 'harness.inbox.snapshot',
    ...notShared('workspace'),
    params: HarnessInboxSnapshotParams,
    handler: async (_params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return readHarnessInboxSnapshot(context.runtime.getOrchestrationDb())
    }
  }),
  defineMethod({
    name: 'harness.outbox.resolve',
    ...notShared('workspace'),
    params: HarnessOutboxResolveParams,
    handler: async (params, context) =>
      await resolveOutboxIntentRpc(context.runtime.getOrchestrationDb(), params, context)
  }),
  defineMethod({
    name: 'harness.programs.list',
    ...notShared('workspace'),
    params: HarnessProgramsListParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      return readLongTermProgramsList(context.runtime.getOrchestrationDb(), params)
    }
  }),
  defineMethod({
    name: 'harness.programs.transitionPhase',
    ...notShared('workspace'),
    params: HarnessProgramsTransitionPhaseParams,
    handler: async (params, context) =>
      transitionLongTermProgramPhaseRpc(context.runtime.getOrchestrationDb(), params, context)
  })
]
