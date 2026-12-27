// Shared wrapper that runs external taint and 2FA challenge tracking on browser.* RPC methods (SRC-18/M-04).
import { defineMethod } from '../../core'
import { trackBrowserRpcResponse } from '../../../orchestration/workers/turn-stops/auth-challenge-guard'

export function defineTrackedBrowserMethod<
  TName extends string,
  TSchema extends Parameters<typeof defineMethod>[0]['params'],
  TResult
>(def: Parameters<typeof defineMethod<TName, TSchema, Promise<TResult>>>[0]) {
  return defineMethod({
    ...def,
    handler: async (params, ctx) => trackBrowserRpcResponse(ctx, await def.handler(params, ctx))
  })
}
