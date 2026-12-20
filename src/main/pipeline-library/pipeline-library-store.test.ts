import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isNativeChatSkillForAgent } from '../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { syncManagedBotPipelineCopies } from '../bots/bot-own-skill-copies'
import {
  resolveEffectivePrimaryBotId,
  watchPrimaryBotChangesForPipelineSync
} from './pipeline-bot-sync'
import { PIPELINE_LIBRARY_METHODS } from '../runtime/rpc/methods/pipeline-library/pipeline-library'
import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'
import { discoverSkills } from '../skills/discovery/skill-native-discovery'
import { movePipelineDirectorySafely, readPipelineEntry } from './pipeline-library-fs'
import {
  activePipelineDiscoveryRoot,
  MAX_PIPELINE_SKILL_FILE_BYTES,
  resolvePipelineLibraryRoots
} from './pipeline-library-paths'
import { PipelineLibraryStore } from './pipeline-library-store'
import type { PipelineDiscoveryContext } from './pipeline-scope-filter'

let sandboxRoot: string
let homeDir: string
let cwdDir: string
const originalPipelineHomeEnv = process.env.ORCA_PIPELINE_LIBRARY_HOME

beforeEach(async () => {
  sandboxRoot = await mkdtemp(join(tmpdir(), 'orca-pipeline-library-'))
  homeDir = join(sandboxRoot, 'home')
  cwdDir = join(sandboxRoot, 'workspace')
  await mkdir(homeDir, { recursive: true })
  await mkdir(cwdDir, { recursive: true })
  delete process.env.ORCA_PIPELINE_LIBRARY_HOME
  clearSkillDiscoveryCaches()
})

afterEach(async () => {
  if (originalPipelineHomeEnv === undefined) {
    delete process.env.ORCA_PIPELINE_LIBRARY_HOME
  } else {
    process.env.ORCA_PIPELINE_LIBRARY_HOME = originalPipelineHomeEnv
  }
  clearSkillDiscoveryCaches()
  if (sandboxRoot) {
    await rm(sandboxRoot, { recursive: true, force: true })
  }
})

async function discoverActiveSkills(pipelineContext?: PipelineDiscoveryContext) {
  return discoverSkills({
    homeDir,
    cwd: cwdDir,
    repos: [],
    includeCwd: false,
    refresh: true,
    ...(pipelineContext ? { pipelineContext } : {})
  })
}

async function discoverActiveSkillNames(
  pipelineContext?: PipelineDiscoveryContext
): Promise<string[]> {
  const result = await discoverActiveSkills(pipelineContext)
  return result.skills.map((skill) => skill.name)
}

async function existsOnDisk(targetPath: string): Promise<boolean> {
  return lstat(targetPath)
    .then(() => true)
    .catch(() => false)
}

describe('PipelineLibraryStore physical isolation, scope enforcement, and safety guards', () => {
  it('isolates staging and disabled pipelines from active skill discovery while enforcing primary-bot scope', async () => {
    const store = new PipelineLibraryStore({
      homeDir,
      onActiveLibraryMutated: () => clearSkillDiscoveryCaches()
    })
    const primaryContext: PipelineDiscoveryContext = {
      botId: 'bot-primary',
      primaryBotId: 'bot-primary'
    }
    const otherBotContext: PipelineDiscoveryContext = {
      botId: 'bot-secondary',
      primaryBotId: 'bot-primary'
    }

    // 1. Draft in staging: physically isolated (0 tokens, never in active discovery)
    const draft = await store.createDraft({
      slug: 'release-audit',
      name: 'Release Audit',
      description: 'Run pre-release checks against [target_repo]',
      body: '## Audit\nInspect /Users/example-user/workspace/demo in [target_repo].',
      source: { kind: 'workflow', refId: 'run-1', title: 'Audit run' }
    })

    expect(draft.state).toBe('staging')
    expect(draft.scope).toBe('primary-bot')
    expect(draft.activeIndexTokens).toBe(0)
    expect(draft.detectedLocalPaths).toHaveLength(1)
    expect(await discoverActiveSkillNames(primaryContext)).not.toContain('Release Audit')

    const initialList = await store.list()
    expect(initialList.counts).toEqual({ staging: 1, active: 0, disabled: 0, total: 1 })
    expect(initialList.tokenBudget.activeEstimatedIndexTokens).toBe(0)
    expect(initialList.tokenBudget.stagingInjectedTokens).toBe(0)
    expect(initialList.tokenBudget.disabledInjectedTokens).toBe(0)

    await writeFile(join(draft.directoryPath, 'checklist.txt'), 'keep-me', 'utf8')

    // 2. Approve & enable -> active directory -> visible ONLY to primary bot, 0 items for others
    const active = await store.approveDraft({
      slug: draft.slug,
      enabled: true,
      body: '## Audit\nInspect [target_path] in [target_repo].'
    })
    expect(active.state).toBe('active')
    expect(active.activeIndexTokens).toBeGreaterThan(0)
    expect(await readFile(join(active.directoryPath, 'checklist.txt'), 'utf8')).toBe('keep-me')
    expect(await discoverActiveSkillNames(primaryContext)).toContain('Release Audit')
    expect(await discoverActiveSkillNames(otherBotContext)).not.toContain('Release Audit')
    expect(await discoverActiveSkillNames()).not.toContain('Release Audit')

    // 3. Disable -> physically moved to pipeline-disabled -> 0 tokens & absent from active discovery
    const disabled = await store.setEnabled({ slug: active.slug, enabled: false })
    expect(disabled.state).toBe('disabled')
    expect(disabled.activeIndexTokens).toBe(0)
    expect(await readFile(join(disabled.directoryPath, 'checklist.txt'), 'utf8')).toBe('keep-me')
    expect(await discoverActiveSkillNames(primaryContext)).not.toContain('Release Audit')

    // 4. Re-enable -> back in active discovery for primary bot only
    const reenabled = await store.setEnabled({ slug: active.slug, enabled: true })
    expect(reenabled.state).toBe('active')
    expect(await readFile(join(reenabled.directoryPath, 'checklist.txt'), 'utf8')).toBe('keep-me')
    expect(await discoverActiveSkillNames(primaryContext)).toContain('Release Audit')
    expect(await discoverActiveSkillNames(otherBotContext)).not.toContain('Release Audit')
  })

  it('enforces all 4 scopes (global, primary-bot, specific-bots, project) with 0-token isolation and supports Claude/Hermes discovery', async () => {
    const store = new PipelineLibraryStore({
      homeDir,
      onActiveLibraryMutated: () => clearSkillDiscoveryCaches()
    })

    const publish = async (input: Parameters<PipelineLibraryStore['createDraft']>[0]) => {
      const created = await store.createDraft(input)
      return store.approveDraft({ slug: created.slug, enabled: true })
    }

    await publish({
      slug: 'global-flow',
      name: 'Global Flow',
      description: 'Visible everywhere',
      scope: 'global',
      body: 'Run global check.'
    })
    await publish({
      slug: 'primary-flow',
      name: 'Primary Flow',
      description: 'Primary bot only',
      scope: 'primary-bot',
      body: 'Run primary check.'
    })
    await publish({
      slug: 'bot-beta-flow',
      name: 'Bot Beta Flow',
      description: 'Specific bot only',
      scope: 'specific-bots',
      targetBots: ['bot-beta'],
      body: 'Run beta check.'
    })
    await publish({
      slug: 'project-alpha-flow',
      name: 'Project Alpha Flow',
      description: 'Project alpha only',
      scope: 'project',
      targetProjects: ['proj-alpha'],
      body: 'Run project check.'
    })

    // Unscoped session sees ONLY global
    expect(await discoverActiveSkillNames()).toEqual(['Global Flow'])

    // Primary bot (bot-alpha, no project) sees global + primary-bot
    expect(
      await discoverActiveSkillNames({ botId: 'bot-alpha', primaryBotId: 'bot-alpha' })
    ).toEqual(['Global Flow', 'Primary Flow'])

    // Specific bot (bot-beta, not primary) sees global + specific-bots
    expect(
      await discoverActiveSkillNames({ botId: 'bot-beta', primaryBotId: 'bot-alpha' })
    ).toEqual(['Bot Beta Flow', 'Global Flow'])

    // Unrelated bot sees ONLY global (0 items from primary-bot / specific-bots / project)
    expect(
      await discoverActiveSkillNames({ botId: 'bot-gamma', primaryBotId: 'bot-alpha' })
    ).toEqual(['Global Flow'])

    // Matching project sees global + project
    expect(
      await discoverActiveSkillNames({
        botId: 'bot-gamma',
        primaryBotId: 'bot-alpha',
        projectId: 'proj-alpha'
      })
    ).toEqual(['Global Flow', 'Project Alpha Flow'])

    // Non-matching project sees ONLY global
    expect(
      await discoverActiveSkillNames({
        botId: 'bot-gamma',
        primaryBotId: 'bot-alpha',
        projectId: 'proj-other'
      })
    ).toEqual(['Global Flow'])

    // skipsSharedSkillFolders: true agents (Claude and Hermes) can discover authorized pipelines
    for (const agent of ['claude', 'hermes'] as const) {
      const result = await discoverActiveSkills({
        botId: 'bot-beta',
        primaryBotId: 'bot-alpha',
        agent
      })
      const names = result.skills.map((skill) => skill.name)
      expect(names).toEqual(['Bot Beta Flow', 'Global Flow'])
      for (const skill of result.skills) {
        expect(isNativeChatSkillForAgent(agent, skill, result)).toBe(true)
      }
    }
  })

  it('syncs authorized pipelines to bot-own skill folders (including Claude/Hermes) and synchronously cleans stale copies on disable, re-scope, or delete', async () => {
    const primaryHome = join(sandboxRoot, 'bots', 'bot-primary')
    const hermesHome = join(sandboxRoot, 'bots', 'bot-hermes')
    const hermesSkillsDir = join(sandboxRoot, 'hermes-home', 'skills')
    await mkdir(primaryHome, { recursive: true })
    await mkdir(hermesHome, { recursive: true })
    await mkdir(hermesSkillsDir, { recursive: true })

    const targets = [
      {
        botId: 'bot-primary',
        homeDir: primaryHome,
        agent: 'claude' as const,
        projectId: 'proj-a'
      },
      {
        botId: 'bot-hermes',
        homeDir: hermesHome,
        agent: 'hermes' as const,
        projectId: 'proj-b',
        hermesSkillsDir
      }
    ]

    const store = new PipelineLibraryStore({
      homeDir,
      onActiveLibraryMutated: async (activePipelines) => {
        await syncManagedBotPipelineCopies({
          activePipelines,
          targets,
          primaryBotId: 'bot-primary'
        })
        clearSkillDiscoveryCaches()
      }
    })

    // Pre-existing user skill with same slug must NOT be overwritten
    const userSkillDir = join(primaryHome, '.claude', 'skills', 'user-owned')
    await mkdir(userSkillDir, { recursive: true })
    await writeFile(join(userSkillDir, 'SKILL.md'), 'user-custom-skill', 'utf8')

    const draftA = await store.createDraft({
      slug: 'ops-audit',
      name: 'Ops Audit',
      scope: 'specific-bots',
      targetBots: ['bot-hermes'],
      body: 'Audit [cluster].'
    })
    await store.approveDraft({ slug: draftA.slug, enabled: true })

    // Hermes bot gets copies in .agents/skills, .claude/skills, AND hermesSkillsDir; primary bot gets NONE
    expect(await existsOnDisk(join(hermesHome, '.agents', 'skills', 'ops-audit', 'SKILL.md'))).toBe(
      true
    )
    expect(await existsOnDisk(join(hermesHome, '.claude', 'skills', 'ops-audit', 'SKILL.md'))).toBe(
      true
    )
    expect(await existsOnDisk(join(hermesSkillsDir, 'ops-audit', 'SKILL.md'))).toBe(true)
    expect(
      await existsOnDisk(join(primaryHome, '.claude', 'skills', 'ops-audit', 'SKILL.md'))
    ).toBe(false)

    // Disabling immediately removes stale copies from ALL target folders (0 stale leakage)
    await store.setEnabled({ slug: 'ops-audit', enabled: false })
    expect(await existsOnDisk(join(hermesHome, '.agents', 'skills', 'ops-audit'))).toBe(false)
    expect(await existsOnDisk(join(hermesHome, '.claude', 'skills', 'ops-audit'))).toBe(false)
    expect(await existsOnDisk(join(hermesSkillsDir, 'ops-audit'))).toBe(false)

    // Re-enable -> copies restored; delete -> copies synchronously purged
    await store.setEnabled({ slug: 'ops-audit', enabled: true })
    expect(await existsOnDisk(join(hermesSkillsDir, 'ops-audit', 'SKILL.md'))).toBe(true)

    // Re-scoping via sync (e.g. scope changed away from bot-hermes to bot-primary) cleans bot-hermes immediately
    const currentActive = (await store.list()).active
    await syncManagedBotPipelineCopies({
      activePipelines: currentActive.map((entry) => ({
        ...entry,
        scope: 'primary-bot',
        targetBots: []
      })),
      targets,
      primaryBotId: 'bot-primary'
    })
    expect(await existsOnDisk(join(hermesSkillsDir, 'ops-audit'))).toBe(false)
    expect(
      await existsOnDisk(join(primaryHome, '.claude', 'skills', 'ops-audit', 'SKILL.md'))
    ).toBe(true)

    // Deleting removes all managed copies from primary bot while leaving user-owned skills untouched
    await store.deletePipeline('ops-audit')
    expect(await existsOnDisk(join(primaryHome, '.claude', 'skills', 'ops-audit'))).toBe(false)
    expect(await readFile(join(userSkillDir, 'SKILL.md'), 'utf8')).toBe('user-custom-skill')
  })

  it('rejects symlinks/junctions escaping managed roots and rejects oversized SKILL.md files over 256 KB', async () => {
    const store = new PipelineLibraryStore({ homeDir })
    const outsideDir = join(sandboxRoot, 'outside-secret')
    await mkdir(outsideDir, { recursive: true })
    const outsideSkill = join(outsideDir, 'SKILL.md')
    await writeFile(outsideSkill, '---\nname: Escaped\ndescription: Nope\n---\nSecret', 'utf8')

    // 1. Directory symlink / junction inside active root is rejected
    await mkdir(store.roots.activeDir, { recursive: true })
    const linkedPackageDir = join(store.roots.activeDir, 'escaped-pkg')
    await symlink(outsideDir, linkedPackageDir, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(readPipelineEntry(store.roots, 'active', 'escaped-pkg')).rejects.toThrow(
      /symbolic link|junction/i
    )
    await expect(store.deletePipeline('escaped-pkg')).rejects.toThrow(/symbolic link|junction/i)
    // Verify the outside directory was NEVER deleted!
    expect(await existsOnDisk(outsideSkill)).toBe(true)

    // 2. Oversized SKILL.md (> 256 KB) is rejected before reading
    const oversizedDir = join(store.roots.stagingDir, 'oversized-draft')
    await mkdir(oversizedDir, { recursive: true })
    const hugeBody = 'a'.repeat(MAX_PIPELINE_SKILL_FILE_BYTES + 1024)
    await writeFile(
      join(oversizedDir, 'SKILL.md'),
      `---\nname: Oversized\ndescription: Too large\n---\n\n${hugeBody}\n`,
      'utf8'
    )
    await expect(readPipelineEntry(store.roots, 'staging', 'oversized-draft')).rejects.toThrow(
      /exceeds maximum size/i
    )
  })

  it('cleans dual-state leftovers in setEnabled and deletePipeline, and uses atomic .tmp-* EXDEV fallback with failure cleanup', async () => {
    const store = new PipelineLibraryStore({ homeDir })
    const draft = await store.createDraft({
      slug: 'dual-state-flow',
      name: 'Dual State Flow',
      scope: 'global',
      body: 'Step 1: verify'
    })
    await store.approveDraft({ slug: draft.slug, enabled: true })

    // Simulate a dual-state collision where both active/ and disabled/ hold the same slug
    const activeDir = join(store.roots.activeDir, 'dual-state-flow')
    const disabledDir = join(store.roots.disabledDir, 'dual-state-flow')
    await mkdir(disabledDir, { recursive: true })
    await writeFile(
      join(disabledDir, 'SKILL.md'),
      await readFile(join(activeDir, 'SKILL.md'), 'utf8'),
      'utf8'
    )

    // setEnabled(false) must remove the leftover active directory so it never remains active on disk
    const disabled = await store.setEnabled({ slug: 'dual-state-flow', enabled: false })
    expect(disabled.state).toBe('disabled')
    expect(await existsOnDisk(activeDir)).toBe(false)
    expect(await existsOnDisk(disabledDir)).toBe(true)

    // Re-create dual-state collision and verify deletePipeline cleans BOTH active and disabled
    await mkdir(activeDir, { recursive: true })
    await writeFile(
      join(activeDir, 'SKILL.md'),
      await readFile(join(disabledDir, 'SKILL.md'), 'utf8'),
      'utf8'
    )
    const deleted = await store.deletePipeline('dual-state-flow')
    expect(deleted.deleted).toBe(true)
    expect(await existsOnDisk(activeDir)).toBe(false)
    expect(await existsOnDisk(disabledDir)).toBe(false)

    // EXDEV fallback: atomic .tmp-* copy + rename succeeds cleanly and leaves no .tmp-* leftovers
    const exdevSourceRoot = join(sandboxRoot, 'exdev-src')
    const exdevTargetRoot = join(sandboxRoot, 'exdev-dst')
    const exdevSource = join(exdevSourceRoot, 'my-pipe')
    const exdevTarget = join(exdevTargetRoot, 'my-pipe')
    await mkdir(exdevSource, { recursive: true })
    await mkdir(exdevTargetRoot, { recursive: true })
    await writeFile(join(exdevSource, 'SKILL.md'), '---\nname: Exdev\n---\nBody', 'utf8')

    const exdevError = Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
    await movePipelineDirectorySafely(exdevSource, exdevTarget, {
      renameFn: async () => {
        throw exdevError
      }
    })
    expect(await existsOnDisk(exdevSource)).toBe(false)
    expect(await readFile(join(exdevTarget, 'SKILL.md'), 'utf8')).toContain('name: Exdev')
    const targetChildren = await readdir(exdevTargetRoot)
    expect(targetChildren.filter((name) => name.startsWith('.tmp-'))).toEqual([])

    // EXDEV failure cleanup: if target dir cannot be finalized, no .tmp-* directory leaks
    const failSrc = join(exdevSourceRoot, 'fail-pipe')
    await mkdir(failSrc, { recursive: true })
    await writeFile(join(failSrc, 'SKILL.md'), '---\nname: Fail\n---\nBody', 'utf8')
    // Pre-create target right after initial check? Instead force cp failure by placing a symlink inside failSrc.
    await symlink(
      exdevTarget,
      join(failSrc, 'evil-link'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(
      movePipelineDirectorySafely(failSrc, join(exdevTargetRoot, 'fail-pipe'), {
        renameFn: async () => {
          throw exdevError
        }
      })
    ).rejects.toThrow(/symbolic link|junction/i)
    const targetChildrenAfterFail = await readdir(exdevTargetRoot)
    expect(targetChildrenAfterFail.filter((name) => name.startsWith('.tmp-'))).toEqual([])
  })

  it('honors ORCA_PIPELINE_LIBRARY_HOME in activePipelineDiscoveryRoot and resolvePipelineLibraryRoots', () => {
    const customHome = join(sandboxRoot, 'custom-pipeline-home')
    process.env.ORCA_PIPELINE_LIBRARY_HOME = customHome

    const roots = resolvePipelineLibraryRoots({ homeDir })
    expect(roots.orcaRootDir).toBe(resolve(customHome))
    expect(roots.activeDir).toBe(resolve(customHome, 'pipelines'))

    const discoveryRoot = activePipelineDiscoveryRoot(homeDir)
    expect(discoveryRoot.path).toBe(roots.activeDir)
  })

  it('rejects invalid explicit slugs in createDraft and strips trailing hyphens during allocateUniqueSlug truncation', async () => {
    const store = new PipelineLibraryStore({ homeDir })

    await expect(
      store.createDraft({
        slug: '../escape',
        name: 'Bad Explicit Slug',
        body: 'Step 1'
      })
    ).rejects.toThrow(/Invalid pipeline slug/i)

    await expect(
      store.createDraft({
        slug: 'Upper_Case!',
        name: 'Bad Case Slug',
        body: 'Step 1'
      })
    ).rejects.toThrow(/Invalid pipeline slug/i)

    // 57 chars + '-' at index 57 (58th char) + 'tail' -> truncation to 58 chars ends with '-' before cleanup
    const baseNameWithHyphenAt58 = `${'a'.repeat(57)}-tail`
    const first = await store.createDraft({ name: baseNameWithHyphenAt58, body: 'Step 1' })
    const second = await store.createDraft({ name: baseNameWithHyphenAt58, body: 'Step 2' })
    expect(first.slug).toBe(`${'a'.repeat(57)}-tail`)
    expect(second.slug).toBe(`${'a'.repeat(57)}-2`)
    expect(second.slug).not.toContain('--')
  })

  it('assigns skills-admin permission to the 6 disk-writing RPC methods and workspace to read/render methods', () => {
    const byName = new Map(
      PIPELINE_LIBRARY_METHODS.map((method) => [method.name, method.permission])
    )
    expect(byName.get('pipelineLibrary.list')).toBe('workspace')
    expect(byName.get('pipelineLibrary.renderLaunchPrompt')).toBe('workspace')
    expect(byName.get('pipelineLibrary.createDraft')).toBe('skills-admin')
    expect(byName.get('pipelineLibrary.updateDraft')).toBe('skills-admin')
    expect(byName.get('pipelineLibrary.approveDraft')).toBe('skills-admin')
    expect(byName.get('pipelineLibrary.discardDraft')).toBe('skills-admin')
    expect(byName.get('pipelineLibrary.setEnabled')).toBe('skills-admin')
    expect(byName.get('pipelineLibrary.deletePipeline')).toBe('skills-admin')
  })

  it('ignores nested .staging and .disabled directories inside active skill roots as defense in depth', async () => {
    const activeRoot = join(homeDir, '.orca', 'pipelines')
    await mkdir(join(activeRoot, '.staging', 'hidden-draft'), { recursive: true })
    await writeFile(
      join(activeRoot, '.staging', 'hidden-draft', 'SKILL.md'),
      '---\nname: Hidden Draft\ndescription: Must not load\nscope: global\n---\n',
      'utf8'
    )
    await mkdir(join(activeRoot, '.disabled', 'hidden-off'), { recursive: true })
    await writeFile(
      join(activeRoot, '.disabled', 'hidden-off', 'SKILL.md'),
      '---\nname: Hidden Disabled\ndescription: Must not load\nscope: global\n---\n',
      'utf8'
    )

    const discovered = await discoverActiveSkillNames()
    expect(discovered).not.toContain('Hidden Draft')
    expect(discovered).not.toContain('Hidden Disabled')
  })

  it('aligns primary-bot pipeline scope with M6 ui.primaryBotId and re-syncs bot copies when primaryBotId changes', async () => {
    const botAHome = join(sandboxRoot, 'bot-a-home')
    const botBHome = join(sandboxRoot, 'bot-b-home')
    await mkdir(botAHome, { recursive: true })
    await mkdir(botBHome, { recursive: true })

    const bots = [{ id: 'bot-a' }, { id: 'bot-b' }]
    let uiState: { primaryBotId?: string | null } = { primaryBotId: 'local/bot-b' }
    const listeners = new Set<(ui: { primaryBotId?: string | null }) => void>()
    const mockStore = {
      getUI: () => uiState,
      onUIChanged: (listener: (ui: { primaryBotId?: string | null }) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }

    expect(resolveEffectivePrimaryBotId(mockStore, bots)).toBe('bot-b')
    expect(resolveEffectivePrimaryBotId({ getUI: () => ({ primaryBotId: null }) }, bots)).toBe(
      'bot-a'
    )
    expect(
      resolveEffectivePrimaryBotId({ getUI: () => ({ primaryBotId: 'runtime:env-1/bot-r' }) }, bots)
    ).toBe('runtime:env-1/bot-r')

    const library = new PipelineLibraryStore({ homeDir })
    const draft = await library.createDraft({
      slug: 'lead-triage',
      name: 'Lead Triage',
      scope: 'primary-bot',
      body: 'Triage incoming issues.'
    })
    await library.approveDraft({ slug: draft.slug, enabled: true })
    const activePipelines = (await library.list()).active
    const targets = [
      { botId: 'bot-a', homeDir: botAHome, agent: 'claude' as const },
      { botId: 'bot-b', homeDir: botBHome, agent: 'claude' as const }
    ]

    const syncForCurrentPrimary = async (): Promise<void> => {
      await syncManagedBotPipelineCopies({
        activePipelines,
        targets,
        primaryBotId: resolveEffectivePrimaryBotId(mockStore, bots)
      })
    }

    await syncForCurrentPrimary()
    expect(await existsOnDisk(join(botBHome, '.claude', 'skills', 'lead-triage', 'SKILL.md'))).toBe(
      true
    )
    expect(await existsOnDisk(join(botAHome, '.claude', 'skills', 'lead-triage', 'SKILL.md'))).toBe(
      false
    )

    const onChanged = vi.fn(() => syncForCurrentPrimary())
    const stop = watchPrimaryBotChangesForPipelineSync(mockStore, onChanged)

    // Equivalent normalized ID does not trigger redundant resync
    uiState = { primaryBotId: 'bot-b' }
    for (const listener of listeners) {
      listener(uiState)
    }
    expect(onChanged).not.toHaveBeenCalled()

    // Switching primaryBotId to null falls back to bots[0] (bot-a) and moves the managed copy
    uiState = { primaryBotId: null }
    for (const listener of listeners) {
      listener(uiState)
    }
    expect(onChanged).toHaveBeenCalledTimes(1)
    await vi.waitFor(async () => {
      expect(
        await existsOnDisk(join(botAHome, '.claude', 'skills', 'lead-triage', 'SKILL.md'))
      ).toBe(true)
      expect(await existsOnDisk(join(botBHome, '.claude', 'skills', 'lead-triage'))).toBe(false)
    })

    stop()
    uiState = { primaryBotId: 'bot-b' }
    for (const listener of listeners) {
      listener(uiState)
    }
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})
