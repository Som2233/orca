import type {
  BotCapabilitiesBundleShowResult,
  BotCapabilitiesCliListResult,
  BotCapabilitiesCliProbeResult,
  BotCapabilitiesSkillDetail,
  BotCapabilitiesSkillsResult,
  BotCapabilityBundleRecord,
  BotCapabilityCliEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  isValidSkillSummaryKey,
  normalizeSkillSummaryKey
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import type { Bot } from '#shared/bot-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callBotRpc } from '@/lib/bot-hosts'
import { removeBotTool } from '../tools/bot-tools-client'
import { readMcpServerList, type McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'

import {
  listSecurityApprovals,
  type SecurityApprovalCardItem
} from '../../native-chat/bot-items/decision-card/security-approval-client'

export type AsyncOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown }

export type CapabilitiesSnapshot = {
  cliEntries: BotCapabilityCliEntry[]
  skillsData: BotCapabilitiesSkillsResult
  hostMcpList: McpServerList | null
  bundleRecord: BotCapabilityBundleRecord | null
  pendingBundleApproval: SecurityApprovalCardItem | null
}

export const EMPTY_SKILLS_RESULT: BotCapabilitiesSkillsResult = {
  skills: [],
  builtins: [],
  builtinCount: 0
}

export async function loadCapabilitiesSnapshot(params: {
  bot: Bot
  restrictedView: boolean
  includeBuiltins: boolean
  refresh: boolean
  stableMcpTarget: RuntimeClientTarget
}): Promise<CapabilitiesSnapshot> {
  const { bot, restrictedView, includeBuiltins, refresh, stableMcpTarget } = params
  if (restrictedView) {
    return {
      cliEntries: [],
      skillsData: EMPTY_SKILLS_RESULT,
      hostMcpList: null,
      bundleRecord: null,
      pendingBundleApproval: null
    }
  }
  const [cliResult, skillsResult, hostMcpList, bundleResult, pendingApprovals] = await Promise.all([
    callBotRpc<BotCapabilitiesCliListResult>(bot, 'bots.capabilities.cli.list', {
      botId: bot.id,
      ...(refresh ? { refresh: true } : {})
    }).catch(() => ({ entries: [] })),
    callBotRpc<BotCapabilitiesSkillsResult>(bot, 'bots.capabilities.skills.list', {
      botId: bot.id,
      includeBuiltins,
      ...(refresh ? { refresh: true } : {})
    }).catch(() => EMPTY_SKILLS_RESULT),
    readMcpServerList(stableMcpTarget).catch(() => null),
    callBotRpc<BotCapabilitiesBundleShowResult>(bot, 'bots.capabilities.show', {
      botId: bot.id
    }).catch(() => ({ botId: bot.id, record: null })),
    listSecurityApprovals({ status: 'pending', includeChatless: true }).catch(() => [])
  ])
  const pendingBundleApproval =
    pendingApprovals.find(
      (item) => item.approvalKind === 'capability_bundle_apply' && item.targetRefId === bot.id
    ) ?? null
  return {
    cliEntries: cliResult.entries,
    skillsData: skillsResult,
    hostMcpList,
    bundleRecord: bundleResult.record ?? null,
    pendingBundleApproval
  }
}

export async function runCliVersionProbe(
  bot: Bot,
  command: string
): Promise<AsyncOutcome<BotCapabilitiesCliProbeResult | null>> {
  try {
    const response = await callBotRpc<{ results: BotCapabilitiesCliProbeResult[] }>(
      bot,
      'bots.capabilities.cli.probe',
      { botId: bot.id, command, refresh: true }
    )
    return { ok: true, value: response.results[0] ?? null }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runRemoveMcpTool(bot: Bot, name: string): Promise<AsyncOutcome<true>> {
  try {
    await removeBotTool(bot, name)
    return { ok: true, value: true }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runRemoveCliCommand(bot: Bot, command: string): Promise<AsyncOutcome<true>> {
  try {
    await callBotRpc(bot, 'bots.capabilities.cli.remove', { botId: bot.id, command })
    return { ok: true, value: true }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runUnmountSkill(bot: Bot, folderName: string): Promise<AsyncOutcome<true>> {
  try {
    await callBotRpc(bot, 'bots.capabilities.skills.unmount', {
      botId: bot.id,
      skillId: folderName
    })
    return { ok: true, value: true }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runLoadSkillDetail(
  bot: Bot,
  id: string
): Promise<AsyncOutcome<BotCapabilitiesSkillDetail>> {
  try {
    const detail = await callBotRpc<BotCapabilitiesSkillDetail>(
      bot,
      'bots.capabilities.skills.detail',
      { botId: bot.id, id }
    )
    return { ok: true, value: detail }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runSetSkillSummary(
  bot: Bot,
  key: string,
  summary: string
): Promise<AsyncOutcome<{ key: string; summary: string }>> {
  try {
    const result = await callBotRpc<{ key: string; summary: string }>(
      bot,
      'bots.capabilities.skills.setSummary',
      { key, summary }
    )
    return { ok: true, value: result }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runRemoveSkillSummaries(
  bot: Bot,
  rawKeys: readonly string[]
): Promise<AsyncOutcome<{ keys: string[]; removedCount: number }>> {
  const uniqueKeys: string[] = []
  const seen = new Set<string>()
  for (const rawKey of rawKeys) {
    const normalized = normalizeSkillSummaryKey(rawKey)
    if (isValidSkillSummaryKey(normalized) && !seen.has(normalized)) {
      seen.add(normalized)
      uniqueKeys.push(normalized)
    }
  }
  try {
    let removedCount = 0
    for (const key of uniqueKeys) {
      const result = await callBotRpc<{ key: string; removed: boolean }>(
        bot,
        'bots.capabilities.skills.removeSummary',
        { key }
      )
      if (result.removed) {
        removedCount += 1
      }
    }
    return { ok: true, value: { keys: uniqueKeys, removedCount } }
  } catch (error) {
    return { ok: false, error }
  }
}
