import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'
import { discoverSkills } from '../skills/discovery/skill-native-discovery'
import { PipelineLibraryStore } from './pipeline-library-store'

let sandboxRoot: string
let homeDir: string
let cwdDir: string

beforeEach(async () => {
  sandboxRoot = await mkdtemp(join(tmpdir(), 'orca-pipeline-library-'))
  homeDir = join(sandboxRoot, 'home')
  cwdDir = join(sandboxRoot, 'workspace')
  await mkdir(homeDir, { recursive: true })
  await mkdir(cwdDir, { recursive: true })
  clearSkillDiscoveryCaches()
})

afterEach(async () => {
  clearSkillDiscoveryCaches()
  if (sandboxRoot) {
    await rm(sandboxRoot, { recursive: true, force: true })
  }
})

async function discoverActiveSkillNames(): Promise<string[]> {
  const result = await discoverSkills({
    homeDir,
    cwd: cwdDir,
    repos: [],
    includeCwd: false,
    refresh: true
  })
  return result.skills.map((skill) => skill.name)
}

describe('PipelineLibraryStore physical isolation and lifecycle transitions', () => {
  it('isolates staging and disabled pipelines from active skill discovery while exposing active ones', async () => {
    const store = new PipelineLibraryStore({
      homeDir,
      onActiveLibraryMutated: () => clearSkillDiscoveryCaches()
    })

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
    expect(await discoverActiveSkillNames()).not.toContain('Release Audit')

    const initialList = await store.list()
    expect(initialList.counts).toEqual({ staging: 1, active: 0, disabled: 0, total: 1 })
    expect(initialList.tokenBudget.activeEstimatedIndexTokens).toBe(0)
    expect(initialList.tokenBudget.stagingInjectedTokens).toBe(0)
    expect(initialList.tokenBudget.disabledInjectedTokens).toBe(0)

    // Attach an extra package asset to verify directory moves preserve all package files.
    await writeFile(join(draft.directoryPath, 'checklist.txt'), 'keep-me', 'utf8')

    // 2. Approve & enable -> active directory -> discovered by active skill discovery
    const active = await store.approveDraft({
      slug: draft.slug,
      enabled: true,
      body: '## Audit\nInspect [target_path] in [target_repo].'
    })
    expect(active.state).toBe('active')
    expect(active.activeIndexTokens).toBeGreaterThan(0)
    expect(await readFile(join(active.directoryPath, 'checklist.txt'), 'utf8')).toBe('keep-me')
    expect(await discoverActiveSkillNames()).toContain('Release Audit')

    // 3. Disable -> physically moved to pipeline-disabled -> 0 tokens & absent from active discovery
    const disabled = await store.setEnabled({ slug: active.slug, enabled: false })
    expect(disabled.state).toBe('disabled')
    expect(disabled.activeIndexTokens).toBe(0)
    expect(await readFile(join(disabled.directoryPath, 'checklist.txt'), 'utf8')).toBe('keep-me')
    expect(await discoverActiveSkillNames()).not.toContain('Release Audit')

    const disabledList = await store.list()
    expect(disabledList.counts).toEqual({ staging: 0, active: 0, disabled: 1, total: 1 })
    expect(disabledList.tokenBudget.activeEstimatedIndexTokens).toBe(0)
    expect(disabledList.tokenBudget.disabledInjectedTokens).toBe(0)
    expect(disabledList.tokenBudget.disabledSavedTokens).toBeGreaterThan(0)

    // 4. Re-enable -> back in active discovery with package files intact
    const reenabled = await store.setEnabled({ slug: active.slug, enabled: true })
    expect(reenabled.state).toBe('active')
    expect(await readFile(join(reenabled.directoryPath, 'checklist.txt'), 'utf8')).toBe('keep-me')
    expect(await discoverActiveSkillNames()).toContain('Release Audit')
  })

  it('ignores nested .staging and .disabled directories inside active skill roots as defense in depth', async () => {
    const activeRoot = join(homeDir, '.orca', 'pipelines')
    await mkdir(join(activeRoot, '.staging', 'hidden-draft'), { recursive: true })
    await writeFile(
      join(activeRoot, '.staging', 'hidden-draft', 'SKILL.md'),
      '---\nname: Hidden Draft\ndescription: Must not load\n---\n',
      'utf8'
    )
    await mkdir(join(activeRoot, '.disabled', 'hidden-off'), { recursive: true })
    await writeFile(
      join(activeRoot, '.disabled', 'hidden-off', 'SKILL.md'),
      '---\nname: Hidden Disabled\ndescription: Must not load\n---\n',
      'utf8'
    )

    const discovered = await discoverActiveSkillNames()
    expect(discovered).not.toContain('Hidden Draft')
    expect(discovered).not.toContain('Hidden Disabled')
  })

  it('supports updateDraft, approveDraft(enabled: false), discardDraft, renderLaunchPrompt, and deletePipeline', async () => {
    let clock = Date.parse('2026-06-01T10:00:00.000Z')
    const store = new PipelineLibraryStore({
      homeDir,
      now: () => {
        clock += 1000
        return new Date(clock)
      }
    })

    const draftA = await store.createDraft({
      name: 'Dependency Sweep',
      description: 'Update outdated packages',
      body: 'Upgrade [package_name] in {{target_env}}.'
    })

    const updatedA = await store.updateDraft({
      slug: draftA.slug,
      scope: 'specific-bots',
      targetBots: ['bot-1'],
      slots: [
        { name: 'package_name', required: true },
        { name: 'target_env', required: false, defaultValue: 'staging' }
      ]
    })
    expect(updatedA.scope).toBe('specific-bots')
    expect(updatedA.targetBots).toEqual(['bot-1'])

    // Approve directly into disabled ("Save without enabling")
    const savedDisabled = await store.approveDraft({ slug: draftA.slug, enabled: false })
    expect(savedDisabled.state).toBe('disabled')
    expect(savedDisabled.activeIndexTokens).toBe(0)

    // Render launch prompt with default slot fallback & usage tracking
    const rendered = await store.renderLaunchPrompt({
      slug: savedDisabled.slug,
      values: { package_name: 'vitest' }
    })
    expect(rendered.prompt).toContain('Upgrade vitest in staging.')
    expect(rendered.usedDefaults).toEqual(['target_env'])
    expect(rendered.entry.usageCount).toBe(1)
    expect(rendered.entry.lastStatus).toBe('succeeded')
    expect(rendered.entry.lastUsedAt).toBeTruthy()

    // Create & discard a second draft
    const draftB = await store.createDraft({
      name: 'Throwaway Draft',
      body: 'Step 1: ignore'
    })
    await expect(store.discardDraft(draftB.slug)).resolves.toEqual({
      slug: draftB.slug,
      discarded: true
    })

    // Delete published pipeline
    await expect(store.deletePipeline(savedDisabled.slug)).resolves.toEqual({
      slug: savedDisabled.slug,
      deleted: true,
      state: 'disabled'
    })

    const finalList = await store.list()
    expect(finalList.counts.total).toBe(0)
  })
})
