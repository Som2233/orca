import type { BotCapabilitySource } from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import { sanitizeMcpDetail } from '../../../../../shared/bot-capabilities/bot-capabilities-sanitizers'
import {
  botToolProblemText,
  type BotToolProblem,
  type BotTools
} from '../../../../../shared/bot-tools'
import type { Bot } from '../../../../../shared/bot-types'
import {
  isMcpServerOnInWorkspace,
  normalizeMcpAgentId
} from '../../../../../shared/mcp-servers/mcp-servers'
import type { McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'
import type { Translate } from '@/i18n/use-translate'

export type BotCapabilityMcpOrigin = 'bot-own' | 'host-mcp' | 'agent-inherited'

export type BotCapabilityMcpItem = {
  id: string
  name: string
  transport: 'http' | 'stdio' | 'unknown'
  source: BotCapabilitySource
  origin: BotCapabilityMcpOrigin
  summary: string
  detail: string | null
  problemKind: BotToolProblem['kind'] | null
  problemText: string | null
  removable: boolean
  plugin?: boolean
}

function redactSharedMcpDetail(detail: string, remote: boolean, isShared: boolean): string {
  const sanitized = sanitizeMcpDetail(detail)
  if (!isShared) {
    return sanitized
  }
  if (remote) {
    try {
      const parsed = new URL(sanitized)
      return `${parsed.protocol}//${parsed.host}`
    } catch {
      return 'HTTP'
    }
  }
  return 'stdio'
}

export function buildBotCapabilityMcpItems(params: {
  bot: Pick<Bot, 'agent' | 'hostMcpServers'>
  tools: BotTools | null
  problems: Readonly<Record<string, BotToolProblem>>
  hostMcpList: McpServerList | null | undefined
  readOnly: boolean
  isSharedBot: boolean
  t: Translate
}): BotCapabilityMcpItem[] {
  const { bot, tools, problems, hostMcpList, readOnly, isSharedBot, t } = params
  if (!tools) {
    return []
  }

  const restrictedView = readOnly || isSharedBot
  const items: BotCapabilityMcpItem[] = []
  const seenNames = new Set<string>()

  for (const own of tools.own) {
    seenNames.add(own.name.toLowerCase())
    const problem = problems[own.name]
    const problemText = problem ? (botToolProblemText(problem, t) ?? null) : null
    const sanitizedDetail = redactSharedMcpDetail(own.detail, own.remote, restrictedView)
    items.push({
      id: `mcp:own:${own.name}`,
      name: own.name,
      transport: own.remote ? 'http' : 'stdio',
      source: 'bot-mounted',
      origin: 'bot-own',
      summary: problemText ?? sanitizedDetail,
      detail: sanitizedDetail,
      problemKind: problem?.kind ?? (own.keyMissing ? 'failed' : null),
      problemText,
      removable: !restrictedView
    })
  }

  const hostMcpEnabled = tools.hostMcpServers ?? bot.hostMcpServers === true
  if (hostMcpEnabled && !restrictedView && hostMcpList) {
    const agentId = normalizeMcpAgentId(bot.agent)
    const workspaceKey = tools.hostMcpWorkspaceKey ?? null
    for (const server of hostMcpList.servers) {
      if (server.agentsOff.includes(agentId)) {
        continue
      }
      if (workspaceKey !== null && !isMcpServerOnInWorkspace(server.workspaces, workspaceKey)) {
        continue
      }
      if (seenNames.has(server.name.toLowerCase())) {
        continue
      }
      seenNames.add(server.name.toLowerCase())
      const sanitizedEndpoint = sanitizeMcpDetail(server.detail)
      items.push({
        id: `mcp:host:${server.name}`,
        name: server.name,
        transport: server.remote ? 'http' : 'stdio',
        source: 'global-passive',
        origin: 'host-mcp',
        summary: sanitizedEndpoint,
        detail: sanitizedEndpoint,
        problemKind: null,
        problemText: null,
        removable: false
      })
    }
  }

  for (const inherited of tools.inherited) {
    if (seenNames.has(inherited.name.toLowerCase())) {
      continue
    }
    seenNames.add(inherited.name.toLowerCase())
    items.push({
      id: `mcp:inherited:${inherited.name}`,
      name: inherited.name,
      transport: 'unknown',
      source: 'runtime-inherited',
      origin: 'agent-inherited',
      summary: inherited.plugin
        ? t('botCapabilities.mcp.inheritedPluginSummary', 'Inherited from agent plugin')
        : t('botCapabilities.mcp.inheritedSummary', 'Inherited from agent native config'),
      detail: null,
      problemKind: null,
      problemText: null,
      removable: false,
      ...(inherited.plugin ? { plugin: true } : {})
    })
  }

  return items
}
