import { defineTrackedBrowserMethod } from './browser-tracked-method'
import { BrowserTarget } from '../../../../../shared/rpc-contract/rpc-param-primitives'
import { Reload } from '../../../../../shared/rpc-contract/browser/browser-core-params'

export const BROWSER_PAGE_LOAD_METHODS = [
  defineTrackedBrowserMethod({
    name: 'browser.reload',
    permission: 'workspace',
    share: 'not-shared',
    params: Reload,
    handler: async (params, { runtime }) => runtime.browserReload(params)
  }),
  defineTrackedBrowserMethod({
    name: 'browser.stop',
    permission: 'workspace',
    share: 'not-shared',
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserStop(params)
  })
]
