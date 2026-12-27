import { defineTrackedBrowserMethod } from './browser-tracked-method'
import { assertRpcClipboardTextWriteWithinLimit } from '../../clipboard/rpc-clipboard-text-validation'
import {
  Fill,
  KeyboardInsert,
  Type
} from '../../../../../shared/rpc-contract/browser/browser-params'

export const BROWSER_TEXT_METHODS = [
  defineTrackedBrowserMethod({
    name: 'browser.fill',
    permission: 'workspace',
    share: 'not-shared',
    params: Fill,
    handler: async (params, { runtime }) => {
      await assertRpcClipboardTextWriteWithinLimit(params.value)
      return runtime.browserFill(params)
    }
  }),
  defineTrackedBrowserMethod({
    name: 'browser.type',
    permission: 'workspace',
    share: 'not-shared',
    params: Type,
    handler: async (params, { runtime }) => {
      await assertRpcClipboardTextWriteWithinLimit(params.input)
      return runtime.browserType(params)
    }
  }),
  defineTrackedBrowserMethod({
    name: 'browser.keyboardInsertText',
    permission: 'workspace',
    share: 'not-shared',
    params: KeyboardInsert,
    handler: async (params, { runtime }) => {
      await assertRpcClipboardTextWriteWithinLimit(params.text)
      return runtime.browserKeyboardInsertText(params)
    }
  })
]
