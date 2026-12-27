// Multi-domain Dreamer, domain watermarks, and 90-day tamper-proof history Undo RPC methods (SRC-33 / SRC-37).
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  MemoryDomainsListParams,
  MemoryDreamerModeSetParams,
  MemoryDreamerRunParams,
  MemoryHistoryListParams,
  MemoryHistoryUndoParams
} from '../../../../shared/rpc-contract/memory-params'
import { runtimeTidyUpRunner } from '../../../bots/bot-memory-tidy-up-runtime'
import {
  listDomainMemoryHistory,
  readDreamerModeConfig,
  undoDomainMemorySnapshot,
  writeDreamerModeConfig
} from '../../../memory/domain-memory-history'
import { discoverMemoryScopes } from '../../../memory/dreamer-reconciler'
import { resolveMemoryRoot } from '../../../memory/three-domain-memory-root'
import { getThreeDomainMemoryStatus } from '../../../memory/three-domain-memory-service'
import { defineMethod, InvalidArgumentError } from '../core'
import { assertHighAssuranceApprovalCaller } from './harness/security-approval-caller-guard'

function wrapDreamerRpcError(error: unknown): never {
  if (error instanceof InvalidArgumentError) {
    throw error
  }
  throw new InvalidArgumentError(errorMessage(error))
}

export const MEMORY_DREAMER_RPC_METHODS = [
  defineMethod({
    name: 'memory.domains.list',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryDomainsListParams,
    handler: async () => {
      try {
        const memoryRoot = resolveMemoryRoot()
        const scopes = [...(await discoverMemoryScopes(memoryRoot)), 'shared']
        const dreamerConfig = await readDreamerModeConfig()
        const domains = await Promise.all(
          scopes.map(async (scope) => {
            const [status, history] = await Promise.all([
              getThreeDomainMemoryStatus({ scope }, { memoryRoot }),
              listDomainMemoryHistory(scope)
            ])
            return { scope, status, historyCount: history.length }
          })
        )
        return {
          memoryRoot,
          dreamerMode: dreamerConfig.mode,
          dreamerModeUpdatedAt: dreamerConfig.updatedAt,
          domains
        }
      } catch (error) {
        wrapDreamerRpcError(error)
      }
    }
  }),
  defineMethod({
    name: 'memory.dreamer.run',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryDreamerRunParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      try {
        const runner = runtimeTidyUpRunner(context.runtime)
        return await runner.runDomainDreamer({
          mode: params?.mode,
          scopes: params?.scopes,
          force: params?.force ?? true
        })
      } catch (error) {
        wrapDreamerRpcError(error)
      }
    }
  }),
  defineMethod({
    name: 'memory.dreamer.mode.set',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryDreamerModeSetParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      try {
        return await writeDreamerModeConfig(params.mode)
      } catch (error) {
        wrapDreamerRpcError(error)
      }
    }
  }),
  defineMethod({
    name: 'memory.history.list',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryHistoryListParams,
    handler: async (params) => {
      try {
        return { scope: params.scope, rows: await listDomainMemoryHistory(params.scope) }
      } catch (error) {
        wrapDreamerRpcError(error)
      }
    }
  }),
  defineMethod({
    name: 'memory.history.undo',
    permission: 'workspace',
    share: 'not-shared',
    params: MemoryHistoryUndoParams,
    handler: async (params, context) => {
      assertHighAssuranceApprovalCaller(context)
      try {
        return await undoDomainMemorySnapshot({
          scopeKey: params.scope,
          snapshotId: params.snapshotId
        })
      } catch (error) {
        wrapDreamerRpcError(error)
      }
    }
  })
] as const
