import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  BotCapabilitiesCliProbeResult,
  BotCapabilitiesSkillDetail,
  BotCapabilitiesSkillsResult,
  BotCapabilityBundleRecord,
  BotCapabilityCliEntry,
  BotCapabilitySkillEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import type { Bot } from '#shared/bot-types'
import { botTarget } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { useBotTools } from '../tools/bot-tool-checks'
import { botToolErrorMessage } from '../tools/bot-tools-client'
import { changed as notifyToolsChanged } from '../tools/bot-tools-revision'
import type { McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'
import { useStableMcpTarget } from '../../settings/mcp-servers/use-mcp-servers'
import {
  EMPTY_SKILLS_RESULT,
  loadCapabilitiesSnapshot,
  runCliVersionProbe,
  runLoadSkillDetail,
  runRemoveCliCommand,
  runRemoveMcpTool,
  runRemoveSkillSummaries,
  runSetSkillSummary,
  runUnmountSkill
} from './bot-capabilities-actions'
import {
  subscribeSecurityApprovalsChanged,
  type SecurityApprovalCardItem
} from '../../native-chat/bot-items/decision-card/security-approval-client'
import { buildBotCapabilityMcpItems, type BotCapabilityMcpItem } from './bot-capabilities-mcp-items'

export type BotCapabilitiesData = {
  mcpItems: BotCapabilityMcpItem[]
  cliEntries: BotCapabilityCliEntry[]
  skills: BotCapabilitySkillEntry[]
  builtins: BotCapabilitySkillEntry[]
  builtinCount: number
  bundleRecord: BotCapabilityBundleRecord | null
  pendingBundleApproval: SecurityApprovalCardItem | null
  loading: boolean
  refreshing: boolean
  probingCommand: string | null
  removingKey: string | null
  savingSummary: boolean
  refreshAll: () => Promise<void>
  probeCli: (command: string) => Promise<BotCapabilitiesCliProbeResult | null>
  removeMcp: (name: string) => Promise<boolean>
  removeCli: (command: string) => Promise<boolean>
  removeSkill: (folderName: string) => Promise<boolean>
  loadSkillDetail: (id: string) => Promise<BotCapabilitiesSkillDetail | null>
  saveSkillSummary: (key: string, summary: string) => Promise<boolean>
  clearSkillSummary: (keys: readonly string[]) => Promise<boolean>
}

export function useBotCapabilitiesData(options: {
  bot: Bot
  readOnly: boolean
  isSharedBot: boolean
  includeBuiltins: boolean
}): BotCapabilitiesData {
  const { bot, readOnly, isSharedBot, includeBuiltins } = options
  const t = useTranslate()
  const restrictedView = readOnly || isSharedBot

  const { view: toolsView } = useBotTools(bot, 'check')
  const stableMcpTarget = useStableMcpTarget(botTarget(bot))

  const [hostMcpList, setHostMcpList] = useState<McpServerList | null>(null)
  const [cliEntries, setCliEntries] = useState<BotCapabilityCliEntry[]>([])
  const [skillsData, setSkillsData] = useState<BotCapabilitiesSkillsResult>(EMPTY_SKILLS_RESULT)
  const [bundleRecord, setBundleRecord] = useState<BotCapabilityBundleRecord | null>(null)
  const [pendingBundleApproval, setPendingBundleApproval] =
    useState<SecurityApprovalCardItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [probingCommand, setProbingCommand] = useState<string | null>(null)
  const [removingKey, setRemovingKey] = useState<string | null>(null)
  const [savingSummary, setSavingSummary] = useState(false)
  const requestSeqRef = useRef(0)

  const fetchCustomCapabilities = useCallback(
    async (refresh: boolean): Promise<void> => {
      const seq = requestSeqRef.current + 1
      requestSeqRef.current = seq
      if (refresh) {
        setRefreshing(true)
      }
      const snapshot = await loadCapabilitiesSnapshot({
        bot,
        restrictedView,
        includeBuiltins,
        refresh,
        stableMcpTarget
      })
      if (requestSeqRef.current !== seq) {
        return
      }
      setCliEntries(snapshot.cliEntries)
      setSkillsData(snapshot.skillsData)
      setHostMcpList(snapshot.hostMcpList)
      setBundleRecord(snapshot.bundleRecord)
      setPendingBundleApproval(snapshot.pendingBundleApproval)
      setLoading(false)
      setRefreshing(false)
    },
    [bot, includeBuiltins, restrictedView, stableMcpTarget]
  )

  useEffect(() => {
    void fetchCustomCapabilities(false)
    return subscribeSecurityApprovalsChanged(() => void fetchCustomCapabilities(false))
  }, [fetchCustomCapabilities])

  const mcpItems = useMemo(() => {
    if (toolsView.status !== 'ready') {
      return []
    }
    return buildBotCapabilityMcpItems({
      bot,
      tools: toolsView.tools,
      problems: toolsView.problems,
      hostMcpList,
      readOnly,
      isSharedBot,
      t
    })
  }, [bot, hostMcpList, isSharedBot, readOnly, t, toolsView])

  const refreshAll = useCallback(async (): Promise<void> => {
    notifyToolsChanged()
    await fetchCustomCapabilities(true)
  }, [fetchCustomCapabilities])

  const probeCli = useCallback(
    async (command: string): Promise<BotCapabilitiesCliProbeResult | null> => {
      if (restrictedView) {
        return null
      }
      setProbingCommand(command)
      const outcome = await runCliVersionProbe(bot, command)
      setProbingCommand(null)
      if (!outcome.ok) {
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t('botCapabilities.errors.probeFailed', 'Failed to check CLI version')
        )
        return null
      }
      const probed = outcome.value
      if (probed) {
        setCliEntries((prev) =>
          prev.map((entry) =>
            entry.command === command
              ? {
                  ...entry,
                  present: probed.present,
                  resolvedPath: probed.resolvedPath,
                  version: probed.version,
                  versionProbeError: probed.error,
                  probedAt: probed.probedAt
                }
              : entry
          )
        )
      }
      return probed
    },
    [bot, restrictedView, t]
  )

  const removeMcp = useCallback(
    async (name: string): Promise<boolean> => {
      setRemovingKey(`mcp:${name}`)
      const outcome = await runRemoveMcpTool(bot, name)
      setRemovingKey(null)
      if (!outcome.ok) {
        toast.error(botToolErrorMessage(outcome.error))
        return false
      }
      return true
    },
    [bot]
  )

  const removeCli = useCallback(
    async (command: string): Promise<boolean> => {
      setRemovingKey(`cli:${command}`)
      const outcome = await runRemoveCliCommand(bot, command)
      setRemovingKey(null)
      if (!outcome.ok) {
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t('botCapabilities.errors.removeFailed', 'Failed to remove capability')
        )
        return false
      }
      setCliEntries((prev) => prev.filter((entry) => entry.command !== command))
      return true
    },
    [bot, t]
  )

  const removeSkill = useCallback(
    async (folderName: string): Promise<boolean> => {
      setRemovingKey(`skill:${folderName}`)
      const outcome = await runUnmountSkill(bot, folderName)
      if (!outcome.ok) {
        setRemovingKey(null)
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t('botCapabilities.errors.removeFailed', 'Failed to remove capability')
        )
        return false
      }
      await fetchCustomCapabilities(true)
      setRemovingKey(null)
      return true
    },
    [bot, fetchCustomCapabilities, t]
  )

  const loadSkillDetail = useCallback(
    async (id: string): Promise<BotCapabilitiesSkillDetail | null> => {
      if (restrictedView) {
        return null
      }
      const outcome = await runLoadSkillDetail(bot, id)
      if (!outcome.ok) {
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t('botCapabilities.errors.detailFailed', 'Failed to load skill details')
        )
        return null
      }
      return outcome.value
    },
    [bot, restrictedView, t]
  )

  const saveSkillSummary = useCallback(
    async (key: string, summary: string): Promise<boolean> => {
      if (restrictedView) {
        return false
      }
      setSavingSummary(true)
      const outcome = await runSetSkillSummary(bot, key, summary)
      if (!outcome.ok) {
        setSavingSummary(false)
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t('botCapabilities.errors.summarySaveFailed', 'Failed to save short summary')
        )
        return false
      }
      await fetchCustomCapabilities(false)
      setSavingSummary(false)
      return true
    },
    [bot, fetchCustomCapabilities, restrictedView, t]
  )

  const clearSkillSummary = useCallback(
    async (keys: readonly string[]): Promise<boolean> => {
      if (restrictedView) {
        return false
      }
      setSavingSummary(true)
      const outcome = await runRemoveSkillSummaries(bot, keys)
      if (!outcome.ok) {
        setSavingSummary(false)
        toast.error(
          outcome.error instanceof Error
            ? outcome.error.message
            : t('botCapabilities.errors.summaryClearFailed', 'Failed to clear short summary')
        )
        return false
      }
      await fetchCustomCapabilities(false)
      setSavingSummary(false)
      return true
    },
    [bot, fetchCustomCapabilities, restrictedView, t]
  )

  return {
    mcpItems,
    cliEntries,
    skills: skillsData.skills,
    builtins: skillsData.builtins,
    builtinCount: skillsData.builtinCount,
    bundleRecord,
    pendingBundleApproval,
    loading: loading && toolsView.status === 'loading',
    refreshing,
    probingCommand,
    removingKey,
    savingSummary,
    refreshAll,
    probeCli,
    removeMcp,
    removeCli,
    removeSkill,
    loadSkillDetail,
    saveSkillSummary,
    clearSkillSummary
  }
}
