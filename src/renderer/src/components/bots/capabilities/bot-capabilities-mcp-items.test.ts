import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { BotTools } from '../../../../../shared/bot-tools'
import type { McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'
import { buildBotCapabilityMcpItems } from './bot-capabilities-mcp-items'

const t = translate

const sampleTools: BotTools = {
  agent: 'codex',
  hostMcpServers: true,
  hostMcpWorkspaceKey: 'repo-1',
  own: [
    {
      name: 'docs-http',
      detail: 'https://mcp.example.com/sse?token=secret123&mode=read',
      remote: true
    },
    {
      name: 'local-stdio',
      detail: 'node /srv/mcp/server.js --api-key=k_secret',
      remote: false
    }
  ],
  inherited: [{ name: 'native-github' }, { name: 'plugin-search', plugin: true }]
}

const hostMcpList: McpServerList = {
  servers: [
    {
      id: 'srv-1',
      name: 'host-sentry',
      detail: 'https://sentry.example.com/mcp?api_key=leak999',
      transport: 'http',
      remote: true,
      sharedProcess: false,
      agentsOff: [],
      workspaces: { later: true, on: [], off: [] }
    },
    {
      id: 'srv-2',
      name: 'codex-disabled',
      detail: 'https://disabled.example.com/mcp',
      transport: 'http',
      remote: true,
      sharedProcess: false,
      agentsOff: ['codex'],
      workspaces: { later: true, on: [], off: [] }
    },
    {
      id: 'srv-3',
      name: 'other-workspace-only',
      detail: 'https://other.example.com/mcp',
      transport: 'http',
      remote: true,
      sharedProcess: false,
      agentsOff: [],
      workspaces: { later: false, on: ['repo-other'], off: [] }
    }
  ],
  agentFiles: { grok: false, cursor: false, droid: false, antigravity: false }
}

describe('buildBotCapabilityMcpItems', () => {
  it('normalizes own, hostMcpServers, and inherited MCP servers with sanitized details', () => {
    const items = buildBotCapabilityMcpItems({
      bot: { agent: 'codex', hostMcpServers: true },
      tools: sampleTools,
      problems: { 'local-stdio': { kind: 'failed', detail: 'Process exited' } },
      hostMcpList,
      readOnly: false,
      isSharedBot: false,
      t
    })

    expect(items.map((item) => `${item.name}:${item.source}:${item.removable}`)).toEqual([
      'docs-http:bot-mounted:true',
      'local-stdio:bot-mounted:true',
      'host-sentry:global-passive:false',
      'native-github:runtime-inherited:false',
      'plugin-search:runtime-inherited:false'
    ])

    expect(items[0].detail).toBe('https://mcp.example.com/sse?token=[redacted]&mode=read')
    expect(items[1].detail).toBe('node /srv/mcp/server.js --api-key=[redacted]')
    expect(items[1].problemText).toBe('Process exited')
    expect(items[2].detail).toBe('https://sentry.example.com/mcp?api_key=[redacted]')
  })

  it('redacts raw MCP details and hides host MCP servers for shared / readOnly bots', () => {
    const items = buildBotCapabilityMcpItems({
      bot: { agent: 'codex', hostMcpServers: true },
      tools: sampleTools,
      problems: {},
      hostMcpList,
      readOnly: true,
      isSharedBot: true,
      t
    })

    expect(items.some((item) => item.name === 'host-sentry')).toBe(false)
    const docs = items.find((item) => item.name === 'docs-http')
    const stdio = items.find((item) => item.name === 'local-stdio')
    expect(docs?.detail).toBe('https://mcp.example.com')
    expect(docs?.removable).toBe(false)
    expect(stdio?.detail).toBe('stdio')
    expect(stdio?.removable).toBe(false)
  })

  it('also hides host MCP servers and redacts raw details when readOnly is true and isSharedBot is false', () => {
    const items = buildBotCapabilityMcpItems({
      bot: { agent: 'codex', hostMcpServers: true },
      tools: sampleTools,
      problems: {},
      hostMcpList,
      readOnly: true,
      isSharedBot: false,
      t
    })

    expect(items.some((item) => item.name === 'host-sentry')).toBe(false)
    const docs = items.find((item) => item.name === 'docs-http')
    const stdio = items.find((item) => item.name === 'local-stdio')
    expect(docs?.detail).toBe('https://mcp.example.com')
    expect(docs?.removable).toBe(false)
    expect(stdio?.detail).toBe('stdio')
    expect(stdio?.removable).toBe(false)
  })
})
