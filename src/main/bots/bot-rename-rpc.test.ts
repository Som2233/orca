import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import type { Store } from '../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../runtime/repositories/runtime-project-group-controller'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcContext } from '../runtime/rpc/core'
import * as botAgentChoicesModule from '../runtime/rpc/methods/bots-agent-choices'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import * as botLaunchSyncModule from './bot-launch-sync'
import { BotController } from './bot-controller'
import { botHomeFolder, botsRootFolder, localBotHomeFilesystem } from './bot-home'

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

const CLAUDE_CATALOG: AgentSessionModelCatalogResult = {
  origin: 'probe',
  fetchedAt: 1,
  models: [
    {
      id: 'claude-sonnet-4-6',
      label: 'Sonnet 4.6',
      isDefault: true,
      efforts: [
        { value: 'low', label: 'low' },
        { value: 'medium', label: 'medium' },
        { value: 'high', label: 'high' }
      ]
    }
  ]
}

describe('bots.update rename runtime sync', () => {
  let store: Store
  let bots: BotController
  let notifyBotsWritten: ReturnType<typeof vi.fn<(catalogChanged: boolean) => void>>
  let rpcContext: RpcContext

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-rename-profile-'))
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bot-rename-home-'))
    store = createStore()
    notifyBotsWritten = vi.fn()
    const projectGroups = new RuntimeProjectGroupController({
      getStore: () => store,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(async () => undefined),
      acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn()
    })
    bots = new BotController({
      getStore: () => store,
      notifyBotsWritten,
      createFolderWorkspace: async (input) =>
        (await projectGroups.createFolderWorkspace(input)).folderWorkspace,
      deleteFolderWorkspace: vi.fn(async () => undefined),
      deleteBotAutomations: vi.fn(async () => undefined),
      leaveBotGroups: vi.fn(async () => {}),
      botsRoot: () => botsRootFolder(),
      slackIconsRoot: () => join(testState.dir, 'bot-slack-icons'),
      filesystem: localBotHomeFilesystem,
      forgetBot: vi.fn()
    })

    vi.spyOn(botAgentChoicesModule, 'hostBotAgentChoices').mockResolvedValue({
      agents: ['claude', 'codex'],
      defaultAgent: 'claude',
      newChatAgents: [{ agent: 'claude' }, { agent: 'codex' }],
      unavailable: {}
    })
    vi.spyOn(botLaunchSyncModule, 'syncBotLaunchOptions').mockResolvedValue(undefined)

    const runtime = {
      bots,
      structuredAgentModelCatalog: async () => ({
        read: async ({ agent }: { agent: string }) =>
          agent === 'claude' ? CLAUDE_CATALOG : { origin: 'unknown' as const }
      }),
      requireStore: () => store,
      listRepos: () => [],
      listProjects: () => [],
      listVisibleProjectHostSetups: () => [],
      notifyMcpServersChanged: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
    rpcContext = { runtime, caller: LOCAL_CLI_RPC_CALLER } as unknown as RpcContext
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  const runUpdate = (botId: string, updates: BotUpdateParams['updates']) =>
    updateBot({ botId, updates }, rpcContext)

  it('syncs bot.json, AGENTS.md, store, and workspace title for UTF-8 names while preserving SOUL.md and MEMORY.md', async () => {
    const created = await bots.create({ name: 'alpha-bot', agent: 'claude' })
    const home = botHomeFolder(created, botsRootFolder())
    const customSoul = '# Custom Soul\n\nConcise helper instructions.\n'
    const customMemory = '# Memory\n\n- 2026-12-19 keep existing facts\n'
    writeFileSync(join(home, 'SOUL.md'), customSoul, 'utf8')
    writeFileSync(join(home, 'MEMORY.md'), customMemory, 'utf8')
    notifyBotsWritten.mockClear()

    const { bot: renamed } = await runUpdate(created.id, { name: '测试助手 🚀' })

    expect(renamed.id).toBe(created.id)
    expect(renamed.folder).toBe(created.folder)
    expect(renamed.folderWorkspaceId).toBe(created.folderWorkspaceId)
    expect(renamed.name).toBe('测试助手 🚀')
    expect(notifyBotsWritten).toHaveBeenCalledWith(true)

    const storedBot = store.getBots().find((entry) => entry.id === created.id)
    expect(storedBot?.name).toBe('测试助手 🚀')

    const workspace = store
      .getFolderWorkspaces()
      .find((entry) => entry.id === created.folderWorkspaceId)
    expect(workspace?.name).toBe('测试助手 🚀')

    const botJson = JSON.parse(readFileSync(join(home, 'bot.json'), 'utf8'))
    expect(botJson).toMatchObject({ id: created.id, name: '测试助手 🚀', agent: 'claude' })

    const agentsMd = readFileSync(join(home, 'AGENTS.md'), 'utf8')
    expect(agentsMd).toContain('# 测试助手 🚀')
    expect(agentsMd).toContain('You are 测试助手 🚀, a bot that runs in Orca.')

    expect(readFileSync(join(home, 'SOUL.md'), 'utf8')).toBe(customSoul)
    expect(readFileSync(join(home, 'MEMORY.md'), 'utf8')).toBe(customMemory)
  })

  it('rejects duplicate names case-insensitively without mutating files or state, and supports combined name + setupEdit', async () => {
    const alpha = await bots.create({ name: 'alpha-bot', agent: 'claude' })
    await bots.create({ name: 'beta-bot', agent: 'claude' })
    const home = botHomeFolder(alpha, botsRootFolder())
    const customSoul = 'Unchanged soul body.\n'
    writeFileSync(join(home, 'SOUL.md'), customSoul, 'utf8')

    await expect(runUpdate(alpha.id, { name: 'BETA-BOT' })).rejects.toThrow('bot_name_taken')
    expect(store.getBots().find((entry) => entry.id === alpha.id)?.name).toBe('alpha-bot')
    expect(JSON.parse(readFileSync(join(home, 'bot.json'), 'utf8')).name).toBe('alpha-bot')

    const { bot: combined } = await runUpdate(alpha.id, {
      name: 'gamma-bot',
      setupEdit: { model: 'claude-sonnet-4-6', effort: 'high' }
    })
    expect(combined).toMatchObject({
      id: alpha.id,
      name: 'gamma-bot',
      agent: 'claude',
      launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } }
    })
    expect(JSON.parse(readFileSync(join(home, 'bot.json'), 'utf8')).name).toBe('gamma-bot')
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toContain('# gamma-bot')
    expect(readFileSync(join(home, 'SOUL.md'), 'utf8')).toBe(customSoul)
  })
})
