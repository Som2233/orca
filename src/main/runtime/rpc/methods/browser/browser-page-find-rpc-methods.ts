import { defineTrackedBrowserMethod } from './browser-tracked-method'
import { BrowserTarget } from '../../../../../shared/rpc-contract/rpc-param-primitives'
import { FindInPage } from '../../../../../shared/rpc-contract/browser/browser-core-params'

// Chromium find in page; browser.find is the element locator.
export const BROWSER_PAGE_FIND_METHODS = [
  defineTrackedBrowserMethod({
    name: 'browser.findInPage',
    permission: 'workspace',
    share: 'not-shared',
    params: FindInPage,
    handler: async (params, { runtime }) => runtime.browserFindInPage(params)
  }),
  defineTrackedBrowserMethod({
    name: 'browser.stopFindInPage',
    permission: 'workspace',
    share: 'not-shared',
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserStopFindInPage(params)
  })
]
