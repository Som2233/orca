// RPC-side close guard enforcement for bot item writes (`done`, `cancel`, `set --status done|canceled`).
import {
  assertBotItemCloseAllowed,
  inspectBotItemCloseGuard
} from '../../../bots/bot-item-close-guard'
import { assertBotItemCloseForceArgs, linkWords } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { assertBotItemOwnerWrite } from '../../../bots/bot-items-tables'
import type { RpcContext } from '../core'
import type { BotItemWriter } from './bots-items-caller'

export async function checkBotItemCloseGuard(args: {
  context: RpcContext
  writer: BotItemWriter
  item: BotItemRecord
  to: 'done' | 'canceled'
  note?: string
  reason?: string
  force?: boolean
}): Promise<{ checkedLinks?: string[] }> {
  const { context, writer, item, to, note, reason, force } = args
  context.signal?.throwIfAborted()
  assertBotItemOwnerWrite(item, writer.actor, to)
  assertBotItemCloseForceArgs({ to, note, reason, force })
  if (force) {
    return {}
  }
  const { botItems } = context.runtime
  const rawLinks = await botItems.store().links(item.uid)
  const orchestrationDb =
    typeof context.runtime.getOrchestrationDb === 'function'
      ? context.runtime.getOrchestrationDb()
      : null
  if (rawLinks.length === 0 && !orchestrationDb) {
    return { checkedLinks: [] }
  }
  context.signal?.throwIfAborted()
  const links = rawLinks.length > 0 ? await botItems.join.readCloseGuardLinkViews(rawLinks) : []
  context.signal?.throwIfAborted()
  const { openWork } = await inspectBotItemCloseGuard(
    links,
    botItems.refreshPrState,
    Date.now,
    context.signal,
    orchestrationDb,
    item.uid
  )
  context.signal?.throwIfAborted()
  assertBotItemCloseAllowed(item, to, openWork)
  return { checkedLinks: rawLinks.map(linkWords) }
}
