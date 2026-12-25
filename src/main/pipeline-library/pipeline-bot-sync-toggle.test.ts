import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  watchProjectKanbanToggleForPipelineSync,
  wrapBotLaunchWithPipelineSync
} from './pipeline-bot-sync'
import {
  createPipelineLibraryService,
  registerPipelineLibraryBotSyncHandler
} from './pipeline-library-service'
import { PipelineLibraryStore } from './pipeline-library-store'
import { OrcaRuntimeWithBotSessionHost } from '../runtime/orca-runtime-bot-session-host'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const mocks = vi.hoisted(() => ({
  botHomes: new Map<string, string>()
}))

vi.mock('../bots/bot-home', () => ({
  botHomeFolder: (bot: Pick<Bot, 'id'>) => mocks.botHomes.get(bot.id) ?? ''
}))

async function existsOnDisk(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

let sandboxRoot = ''
let homeDir = ''
let prevPipelineHomeEnv: string | undefined

beforeEach(async () => {
  sandboxRoot = await mkdtemp(join(tmpdir(), 'orca-pipeline-sync-toggle-'))
  homeDir = join(sandboxRoot, 'home')
  await mkdir(homeDir, { recursive: true })
  prevPipelineHomeEnv = process.env.ORCA_PIPELINE_LIBRARY_HOME
  process.env.ORCA_PIPELINE_LIBRARY_HOME = join(homeDir, '.orca')
  mocks.botHomes.clear()
  registerPipelineLibraryBotSyncHandler(null)
})

afterEach(async () => {
  registerPipelineLibraryBotSyncHandler(null)
  if (prevPipelineHomeEnv === undefined) {
    delete process.env.ORCA_PIPELINE_LIBRARY_HOME
  } else {
    process.env.ORCA_PIPELINE_LIBRARY_HOME = prevPipelineHomeEnv
  }
  await rm(sandboxRoot, { recursive: true, force: true })
})

function makeBot(id: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pipeline sync reads only id, agent, projectId, and skillProjects on Bot.
  return {
    id,
    name: id,
    agent: 'claude',
    projectId: null,
    skillProjects: []
  } as unknown as Bot
}

function createRuntimeHostHarness(args: {
  bot: Bot
  initialSettings?: Partial<GlobalSettings>
  omitGetSettings?: boolean
}) {
  let settings: Partial<GlobalSettings> = { ...args.initialSettings }
  const settingsListeners = new Set<
    (updates: Partial<GlobalSettings>, next: GlobalSettings) => void
  >()
  const storeObj: Partial<RuntimeStore> = {
    getBots: () => [args.bot],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pipeline sync reads only primaryBotId from getUI().
    getUI: () => ({ primaryBotId: args.bot.id }) as ReturnType<NonNullable<RuntimeStore['getUI']>>,
    ...(args.omitGetSettings
      ? {}
      : {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store returns the subset of GlobalSettings read by pipeline sync.
          getSettings: () => settings as ReturnType<RuntimeStore['getSettings']>
        }),
    onSettingsChanged: (listener) => {
      settingsListeners.add(listener)
      return () => {
        settingsListeners.delete(listener)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake host bound to OrcaRuntimeWithBotSessionHost prototype methods under test.
  const host = Object.create(
    OrcaRuntimeWithBotSessionHost.prototype
  ) as OrcaRuntimeWithBotSessionHost & {
    store: RuntimeStore
    wiredBots: () => readonly Bot[]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store provides getBots, getUI, getSettings, and onSettingsChanged.
  host.store = storeObj as RuntimeStore
  host.wiredBots = () => [args.bot]

  const emitSettings = (updates: Partial<GlobalSettings>): void => {
    settings = { ...settings, ...updates }
    for (const listener of settingsListeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listener reads experimentalProjectKanban from settings.
      listener(updates, settings as GlobalSettings)
    }
  }

  return { host, store: host.store, emitSettings }
}

describe('Pipeline bot sync experimentalProjectKanban gate and live catch-up', () => {
  it('fails closed with zero background disk writes when disabled or when getSettings is absent', async () => {
    const botHome = join(sandboxRoot, 'bot-disabled-home')
    await mkdir(botHome, { recursive: true })
    const bot = makeBot('bot-1')
    mocks.botHomes.set(bot.id, botHome)

    const library = new PipelineLibraryStore({ homeDir })
    await library.createDraft({
      slug: 'release-gate',
      name: 'Release Gate',
      scope: 'global',
      body: 'Run release verification.'
    })
    await library.approveDraft({ slug: 'release-gate', enabled: true })
    const activePipelines = (await library.list()).active
    const syncedSkillPath = join(botHome, '.claude', 'skills', 'release-gate', 'SKILL.md')

    // 1. wrapBotLaunchWithPipelineSync fails closed when disabled and when getSettings is missing.
    const prepareOwnSkills = vi.fn(async () => undefined)
    const wrappedDisabled = wrapBotLaunchWithPipelineSync(
      prepareOwnSkills,
      () => bot,
      () => ({ getSettings: () => ({ experimentalProjectKanban: false }) })
    )
    await wrappedDisabled({})
    expect(prepareOwnSkills).toHaveBeenCalledTimes(1)
    expect(await existsOnDisk(syncedSkillPath)).toBe(false)

    const wrappedMissingGetSettings = wrapBotLaunchWithPipelineSync(
      prepareOwnSkills,
      () => bot,
      () => ({})
    )
    await wrappedMissingGetSettings({})
    expect(await existsOnDisk(syncedSkillPath)).toBe(false)

    // 2. Host sync methods & registered CLI/RPC mutation callback fail closed when disabled.
    const disabledHarness = createRuntimeHostHarness({
      bot,
      initialSettings: { experimentalProjectKanban: false }
    })
    registerPipelineLibraryBotSyncHandler((entries) =>
      disabledHarness.host.syncAllBotPipelineCopies(entries)
    )
    await disabledHarness.host.syncAllBotPipelineCopies(activePipelines)
    await disabledHarness.host.syncAllActiveBotPipelineCopies()
    expect(await existsOnDisk(syncedSkillPath)).toBe(false)

    // Mutate pipeline library through service (CLI/RPC path) while disabled -> zero writes to bot workspace.
    const service = createPipelineLibraryService({ homeDir })
    await service.createDraft({
      slug: 'cli-mutation-pipe',
      name: 'CLI Mutation Pipe',
      scope: 'global',
      body: 'Steps.'
    })
    await service.approveDraft({ slug: 'cli-mutation-pipe', enabled: true })
    expect(
      await existsOnDisk(join(botHome, '.claude', 'skills', 'cli-mutation-pipe', 'SKILL.md'))
    ).toBe(false)

    // 3. Host with absent getSettings also fails closed.
    const absentHarness = createRuntimeHostHarness({ bot, omitGetSettings: true })
    await absentHarness.host.syncAllBotPipelineCopies(activePipelines)
    await absentHarness.host.syncAllActiveBotPipelineCopies()
    expect(await existsOnDisk(syncedSkillPath)).toBe(false)
  })

  it('triggers immediate catch-up sync on false -> true, stays lossless on true -> false, and disposes cleanly', async () => {
    const botHome = join(sandboxRoot, 'bot-live-home')
    const projectDir = join(sandboxRoot, 'sample-project')
    await mkdir(botHome, { recursive: true })
    await mkdir(projectDir, { recursive: true })
    const projectMdPath = join(projectDir, 'PROJECT.md')
    await writeFile(projectMdPath, '# Sample Project\n', 'utf8')

    const bot = makeBot('bot-live')
    mocks.botHomes.set(bot.id, botHome)

    const library = new PipelineLibraryStore({ homeDir })
    await library.createDraft({
      slug: 'live-catchup',
      name: 'Live Catchup',
      scope: 'global',
      body: 'Verify live catchup sync.'
    })
    await library.approveDraft({ slug: 'live-catchup', enabled: true })
    const pipelineSkillFile = join(homeDir, '.orca', 'pipelines', 'live-catchup', 'SKILL.md')
    const botSkillFile = join(botHome, '.claude', 'skills', 'live-catchup', 'SKILL.md')

    const harness = createRuntimeHostHarness({
      bot,
      initialSettings: { experimentalProjectKanban: false }
    })
    harness.host.watchProjectKanbanTogglePipelineSync(harness.store)
    expect(await existsOnDisk(botSkillFile)).toBe(false)

    // Runtime false -> true immediately catches up managed bot pipeline copies without restart.
    harness.emitSettings({ experimentalProjectKanban: true })
    await vi.waitFor(async () => {
      expect(await existsOnDisk(botSkillFile)).toBe(true)
    })

    // Runtime true -> false never deletes or mutates user PROJECT.md or ~/.orca/pipelines* files.
    harness.emitSettings({ experimentalProjectKanban: false })
    expect(await readFile(projectMdPath, 'utf8')).toBe('# Sample Project\n')
    expect(await existsOnDisk(pipelineSkillFile)).toBe(true)

    // Dispose unsubscribes listener so subsequent false -> true no longer triggers sync on the disposed host.
    const onEnabled = vi.fn()
    const stopStandalone = watchProjectKanbanToggleForPipelineSync(harness.store, onEnabled)
    harness.host.disposeBotPipelineSync()
    harness.emitSettings({ experimentalProjectKanban: true })
    expect(onEnabled).toHaveBeenCalledTimes(1)

    stopStandalone()
    harness.emitSettings({ experimentalProjectKanban: false })
    harness.emitSettings({ experimentalProjectKanban: true })
    expect(onEnabled).toHaveBeenCalledTimes(1)
  })
})
