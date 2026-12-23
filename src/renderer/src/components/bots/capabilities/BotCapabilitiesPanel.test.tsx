// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import { BotCapabilitiesPanel } from './BotCapabilitiesPanel'

const callBotRpcMock = vi.fn()
const removeBotToolMock = vi.fn()
const readMcpServerListMock = vi.fn()

vi.mock('@/lib/bot-hosts', () => ({
  botTarget: () => ({ kind: 'local' }),
  callBotRpc: (...args: unknown[]) => callBotRpcMock(...args)
}))

vi.mock('../bot-tool-checks', () => ({
  useBotTools: () => ({
    view: {
      status: 'ready',
      tools: {
        agent: 'codex',
        hostMcpServers: true,
        hostMcpWorkspaceKey: 'folder:bot-1',
        own: [
          {
            name: 'docs-mcp',
            detail: 'https://mcp.example.com/sse?token=secret123',
            remote: true
          }
        ],
        inherited: [{ name: 'native-mcp' }]
      },
      problems: {}
    }
  })
}))

vi.mock('../bot-tools-client', () => ({
  botToolErrorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  removeBotTool: (...args: unknown[]) => removeBotToolMock(...args)
}))

vi.mock('../bot-tools-revision', () => ({
  changed: vi.fn()
}))

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  readMcpServerList: (...args: unknown[]) => readMcpServerListMock(...args)
}))

vi.mock('../../settings/bots/BotConnectorsSection', () => ({
  BotConnectorsSection: ({ readOnly }: { readOnly?: boolean }) => (
    <div data-testid="upstream-connectors-section" data-readonly={String(Boolean(readOnly))}>
      ConnectorsSection
    </div>
  )
}))

const BOT: Bot = {
  id: 'bot-1',
  name: 'Alpha',
  agent: 'codex',
  folder: 'alpha',
  folderWorkspaceId: 'bot-1',
  hostId: 'local',
  hostMcpServers: true,
  avatar: mascotAvatar('K2'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  google: false,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

function renderPanel(props: Partial<React.ComponentProps<typeof BotCapabilitiesPanel>> = {}) {
  return render(
    <TooltipProvider>
      <div style={{ width: 380 }}>
        <BotCapabilitiesPanel bot={BOT} {...props} />
      </div>
    </TooltipProvider>
  )
}

describe('BotCapabilitiesPanel', () => {
  beforeEach(() => {
    callBotRpcMock.mockReset()
    removeBotToolMock.mockReset()
    readMcpServerListMock.mockReset()
    readMcpServerListMock.mockResolvedValue({
      servers: [
        {
          id: 'host-1',
          name: 'host-mcp',
          detail: 'https://host.example.com/mcp?api_key=leak',
          remote: true,
          agentsOff: [],
          workspaces: { later: true, on: [], off: [] }
        }
      ],
      agentFiles: {}
    })
    callBotRpcMock.mockImplementation(
      async (_bot, method: string, params?: Record<string, unknown>) => {
        switch (method) {
          case 'bots.capabilities.cli.list':
            return {
              entries: [
                {
                  command: 'git',
                  label: 'Git',
                  description: 'Version control',
                  versionArgs: ['--version'],
                  source: 'bot-mounted',
                  present: true,
                  resolvedPath: '~/bin/git',
                  version: null,
                  versionProbeError: null,
                  probedAt: null,
                  removable: true,
                  registered: true
                }
              ]
            }
          case 'bots.capabilities.cli.probe':
            return {
              results: [
                {
                  command: 'git',
                  present: true,
                  resolvedPath: '~/bin/git',
                  version: 'git version 2.47.0',
                  error: null,
                  probedAt: 100
                }
              ]
            }
          case 'bots.capabilities.cli.remove':
            return { command: params?.command, removed: true }
          case 'bots.capabilities.skills.list':
            return {
              skills: [
                {
                  id: 'own:code-review',
                  name: 'code-review',
                  description: 'Review code diffs',
                  source: 'bot-mounted',
                  origin: 'bot-own',
                  displayPath: '~/.orca/bots/alpha/skills/code-review',
                  folderName: 'code-review',
                  removable: true,
                  mountedFromVault: true
                },
                {
                  id: 'passive:/global/custom',
                  name: 'global-lint',
                  description: 'Global passive skill',
                  source: 'global-passive',
                  origin: 'global',
                  displayPath: '~/.agents/skills/global-lint',
                  removable: false
                }
              ],
              builtins: params?.includeBuiltins
                ? [
                    {
                      id: 'builtin:orca:/global/orca-cli',
                      name: 'orca-cli',
                      description: 'Built-in Orca CLI skill',
                      source: 'builtin',
                      origin: 'orca-bundled',
                      displayPath: '~/.agents/skills/orca-cli',
                      removable: false
                    }
                  ]
                : [],
              builtinCount: 1
            }
          case 'bots.capabilities.skills.detail':
            return {
              id: 'own:code-review',
              name: 'code-review',
              description: 'Review code diffs',
              displayPath: '~/.orca/bots/alpha/skills/code-review',
              content: '# Code Review\nVerify tests.',
              truncated: false,
              cliHints: [{ command: 'git', present: true, resolvedPath: '~/bin/git' }]
            }
          case 'bots.capabilities.skills.unmount':
            return { skillId: params?.skillId, removed: true }
          default:
            return {}
        }
      }
    )
  })

  afterEach(() => {
    cleanup()
  })

  it('renders all 4 sections, filters, search, built-in toggle, detail sheet, and 1-click remove', async () => {
    renderPanel()

    expect(screen.getByTestId('upstream-connectors-section')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByText('docs-mcp')).toBeTruthy()
      expect(screen.getByText('host-mcp')).toBeTruthy()
      expect(screen.getByText('native-mcp')).toBeTruthy()
      expect(screen.getByText('Git')).toBeTruthy()
      expect(screen.getByText('code-review')).toBeTruthy()
      expect(screen.getByText('global-lint')).toBeTruthy()
    })

    // Built-in skill hidden by default
    expect(screen.queryByText('orca-cli')).toBeNull()

    // Toggle built-ins ON
    const toggle = screen.getByRole('switch')
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(screen.getByText('orca-cli')).toBeTruthy()
    })

    // Click CLI card -> opens detail drawer and runs Phase 2 version probe
    fireEvent.click(screen.getByText('Git'))
    await waitFor(() => {
      expect(screen.getByText('Check version')).toBeTruthy()
    })
    fireEvent.click(screen.getByText('Check version'))
    await waitFor(() => {
      expect(screen.getAllByText('git version 2.47.0').length).toBeGreaterThanOrEqual(1)
    })

    // Remove CLI from this bot
    fireEvent.click(screen.getByText('Remove from this bot'))
    await waitFor(() => {
      expect(callBotRpcMock).toHaveBeenCalledWith(BOT, 'bots.capabilities.cli.remove', {
        botId: 'bot-1',
        command: 'git'
      })
    })

    // Click mounted Skill card -> shows SKILL.md preview, linked CLI badge, and Remove button
    fireEvent.click(screen.getByText('code-review'))
    await waitFor(() => {
      expect(screen.getByText(/# Code Review/)).toBeTruthy()
      expect(screen.getByText('Remove from this bot')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // Click global-passive Skill card -> read-only (no Remove button)
    await waitFor(() => {
      expect(screen.getByText('global-lint')).toBeTruthy()
    })
    fireEvent.click(screen.getByText('global-lint'))
    await waitFor(() => {
      expect(screen.queryByText('Remove from this bot')).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // Search filter narrows visible cards
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter capabilities' }), {
      target: { value: 'docs-mcp' }
    })
    expect(screen.getByText('docs-mcp')).toBeTruthy()
    expect(screen.queryByText('global-lint')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter capabilities' }), {
      target: { value: '' }
    })

    // Filter to MCP only hides Connectors section
    fireEvent.click(screen.getByRole('tab', { name: 'MCP' }))
    expect(screen.queryByTestId('upstream-connectors-section')).toBeNull()
    expect(screen.getByText('docs-mcp')).toBeTruthy()
  })

  it('hides Local CLI section and CLI tab completely when readOnly or isSharedBot', async () => {
    renderPanel({ readOnly: true, isSharedBot: true })

    await waitFor(() => {
      expect(screen.getByText('docs-mcp')).toBeTruthy()
    })
    expect(screen.queryByRole('tab', { name: 'CLI' })).toBeNull()
    expect(screen.queryByText('Local CLI')).toBeNull()
    expect(screen.queryByText('Git')).toBeNull()
    // Sensitive query token never leaked in rendered DOM
    expect(document.body.textContent).not.toContain('secret123')
    expect(document.body.textContent).not.toContain('leak')
  })

  it('hides Local CLI, Local Skills, Built-in toggle, and Host MCP when readOnly is true with isSharedBot false', async () => {
    renderPanel({ readOnly: true, isSharedBot: false })

    await waitFor(() => {
      expect(screen.getByText('docs-mcp')).toBeTruthy()
    })
    expect(screen.queryByRole('tab', { name: 'CLI' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Skills' })).toBeNull()
    expect(screen.queryByText('Local CLI')).toBeNull()
    expect(screen.queryByText('Extended & Bot Skills')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByText('host-mcp')).toBeNull()
    expect(callBotRpcMock).not.toHaveBeenCalled()
    expect(readMcpServerListMock).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('secret123')
    expect(document.body.textContent).not.toContain('leak')
  })
})
