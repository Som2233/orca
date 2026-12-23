import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  BotCapabilitiesCliListResult,
  BotCapabilitiesCliProbeResult,
  BotCapabilitiesSkillDetail,
  BotCapabilitiesSkillsResult,
  BotCapabilityCliEntry,
  BotCapabilitySkillEntry
} from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import type { Bot } from '../../../../../shared/bot-types'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { useBotTools } from '../bot-tool-checks'
import { botToolErrorMessage, removeBotTool } from '../bot-tools-client'
import { changed as notifyToolsChanged } from '../bot-tools-revision'
import { readMcpServerList, type McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'
import { useStableMcpTarget } from '../../settings/mcp-servers/use-mcp-servers'
import { buildBotCapabilityMcpItems, type BotCapabilityMcpItem } from './bot-capabilities-mcp-items'

export type BotCapabilitiesData = {
  mcpItems: BotCapabilityMcpItem[]
  cliEntries: BotCapabilityCliEntry[]
  skills: BotCapabilitySkillEntry[]
  builtins: BotCapabilitySkillEntry[]
  builtinCount: number
  loading: boolean
  refreshing: boolean
  probingCommand: string | null
  removingKey: string | null
  refreshAll: () => Promise<void>
  probeCli: (command: string) => Promise<BotCapabilitiesCliProbeResult | null>
  removeMcp: (name: string) => Promise<boolean>
  removeCli: (command: string) => Promise<boolean>
  removeSkill: (folderName: string) => Promise<boolean>
  loadSkillDetail: (id: string) => Promise<BotCapabilitiesSkillDetail | null>
}

export function useBotCapabilitiesData(options: {
  bot: Bot
  readOnly: boolean
  isSharedBot: boolean
  includeBuiltins: boolean
}): BotCapabilitiesData {
  const { bot, readOnly, isSharedBot, includeBuiltins } = options
  const t = useTranslate()
  const hideLocalCli = readOnly || isSharedBot

  const { view: toolsView } = useBotTools(bot, 'check')
  const stableMcpTarget = useStableMcpTarget(botTarget(bot))

  const [hostMcpList, setHostMcpList] = useState<McpServerList | null>(null)
  const [cliEntries, setCliEntries] = useState<BotCapabilityCliEntry[]>([])
  const [skillsData, setSkillsData] = useState<BotCapabilitiesSkillsResult>({
    skills: [],
    builtins: [],
    builtinCount: 0
  })
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [probingCommand, setProbingCommand] = useState<string | null>(null)
  const [removingKey, setRemovingKey] = useState<string | null>(null)
  const requestSeqRef = useRef(0)

  const fetchCustomCapabilities = useCallback(
    async (refresh: boolean): Promise<void> => {
      const seq = requestSeqRef.current + 1
      requestSeqRef.current = seq
      if (refresh) {
        setRefreshing(true)
      }
      try {
        const [cliResult, skillsResult, nextHostMcpList] = await Promise.all([
          hideLocalCli
            ? Promise.resolve<BotCapabilitiesCliListResult>({ entries: [] })
            : callBotRpc<BotCapabilitiesCliListResult>(bot, 'bots.capabilities.cli.list', {
                botId: bot.id,
                ...(refresh ? { refresh: true } : {})
              }).catch(() => ({ entries: [] })),
          isSharedBot
            ? Promise.resolve<BotCapabilitiesSkillsResult>({
                skills: [],
                builtins: [],
                builtinCount: 0
              })
            : callBotRpc<BotCapabilitiesSkillsResult>(bot, 'bots.capabilities.skills.list', {
                botId: bot.id,
                includeBuiltins,
                ...(refresh ? { refresh: true } : {})
              }).catch(() => ({ skills: [], builtins: [], builtinCount: 0 })),
          isSharedBot
            ? Promise.resolve<McpServerList | null>(null)
            : readMcpServerList(stableMcpTarget).catch(() => null)
        ])
        if (requestSeqRef.current !== seq) {
          return
        }
        setCliEntries(cliResult.entries)
        setSkillsData(skillsResult)
        setHostMcpList(nextHostMcpList)
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [bot, hideLocalCli, includeBuiltins, isSharedBot, stableMcpTarget]
  )

  useEffect(() => {
    void fetchCustomCapabilities(false)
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
      if (hideLocalCli) {
        return null
      }
      setProbingCommand(command)
      try {
        const response = await callBotRpc<{ results: BotCapabilitiesCliProbeResult[] }>(
          bot,
          'bots.capabilities.cli.probe',
          { botId: bot.id, command, refresh: true }
        )
        const probed = response.results[0] ?? null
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
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t('botCapabilities.errors.probeFailed', 'Failed to check CLI version')
        )
        return null
      } finally {
        setProbingCommand(null)
      }
    },
    [bot, hideLocalCli, t]
  )

  const removeMcp = useCallback(
    async (name: string): Promise<boolean> => {
      setRemovingKey(`mcp:${name}`)
      try {
        await removeBotTool(bot, name)
        return true
      } catch (error) {
        toast.error(botToolErrorMessage(error))
        return false
      } finally {
        setRemovingKey(null)
      }
    },
    [bot]
  )

  const removeCli = useCallback(
    async (command: string): Promise<boolean> => {
      setRemovingKey(`cli:${command}`)
      try {
        await callBotRpc(bot, 'bots.capabilities.cli.remove', { botId: bot.id, command })
        setCliEntries((prev) => prev.filter((entry) => entry.command !== command))
        return true
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t('botCapabilities.errors.removeFailed', 'Failed to remove capability')
        )
        return false
      } finally {
        setRemovingKey(null)
      }
    },
    [bot, t]
  )

  const removeSkill = useCallback(
    async (folderName: string): Promise<boolean> => {
      setRemovingKey(`skill:${folderName}`)
      try {
        await callBotRpc(bot, 'bots.capabilities.skills.unmount', {
          botId: bot.id,
          skillId: folderName
        })
        await fetchCustomCapabilities(true)
        return true
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t('botCapabilities.errors.removeFailed', 'Failed to remove capability')
        )
        return false
      } finally {
        setRemovingKey(null)
      }
    },
    [bot, fetchCustomCapabilities, t]
  )

  const loadSkillDetail = useCallback(
    async (id: string): Promise<BotCapabilitiesSkillDetail | null> => {
      if (isSharedBot) {
        return null
      }
      try {
        return await callBotRpc<BotCapabilitiesSkillDetail>(
          bot,
          'bots.capabilities.skills.detail',
          {
            botId: bot.id,
            id
          }
        )
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t('botCapabilities.errors.detailFailed', 'Failed to load skill details')
        )
        return null
      }
    },
    [bot, isSharedBot, t]
  )

  return {
    mcpItems,
    cliEntries,
    skills: skillsData.skills,
    builtins: skillsData.builtins,
    builtinCount: skillsData.builtinCount,
    loading: loading && toolsView.status === 'loading',
    refreshing,
    probingCommand,
    removingKey,
    refreshAll,
    probeCli,
    removeMcp,
    removeCli,
    removeSkill,
    loadSkillDetail
  }
}
