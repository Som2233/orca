import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import type { SkillDiscoveryResult } from '../../shared/skills/discovery/skills'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { BOT_CAPABILITIES_SKILL_METHODS } from '../runtime/rpc/methods/bot-capabilities/bot-capabilities-skill-methods'
import { isCodexOfficialCachedPluginSkill } from './bot-skill-classification'
import { inspectBotSkills, readBotSkillDetail } from './bot-skills-inspector'
import {
  readSkillSummaries,
  removeSkillSummary,
  setSkillSummary,
  skillSummariesFilePath
} from './skill-summaries-store'
import { mountVaultSkillToBot, skillVaultDirectory } from './skill-vault-store'

async function writeSkill(dir: string, markdown: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const filePath = join(dir, 'SKILL.md')
  await writeFile(filePath, markdown, 'utf8')
  return filePath
}

describe('independent panel skill summaries and Codex official cached plugin folding', () => {
  let rootDir: string
  let userDataDir: string
  let botHomeDir: string
  let globalAgentsDir: string
  let cursorBuiltinDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'orca-skill-summaries-test-'))
    userDataDir = join(rootDir, 'userData')
    botHomeDir = join(rootDir, 'bot-home')
    globalAgentsDir = join(rootDir, 'home', '.agents', 'skills')
    cursorBuiltinDir = join(rootDir, 'home', '.cursor', 'skills-cursor')
    await mkdir(botHomeDir, { recursive: true })
  })

  afterEach(async () => {
    if (rootDir) {
      await rm(rootDir, { recursive: true, force: true })
    }
  })

  it('stores independent panel short summaries with id-first fallback without ever modifying SKILL.md', async () => {
    expect(await readSkillSummaries(userDataDir)).toEqual({ version: 1, summaries: {} })

    const vaultSkillDir = join(skillVaultDirectory(userDataDir), 'code-review')
    await writeSkill(
      vaultSkillDir,
      '---\nname: code-review\ndescription: Original vault description\n---\n# Review\n'
    )
    await mountVaultSkillToBot({
      botHome: botHomeDir,
      skillId: 'code-review',
      agent: 'codex',
      userDataPath: userDataDir
    })
    const mountedSkillFile = join(botHomeDir, 'skills', 'code-review', 'SKILL.md')
    const beforeContent = await readFile(mountedSkillFile, 'utf8')
    const beforeMtimeMs = (await stat(mountedSkillFile)).mtimeMs

    const privateDir = join(botHomeDir, 'skills', 'triage-notes')
    await writeSkill(
      privateDir,
      '---\nname: triage-notes\ndescription: Original private description\n---\n# Triage\n'
    )

    const repoRoot = join(rootDir, 'linked-repo')
    await writeSkill(
      join(repoRoot, '.agents', 'skills', 'release-lint'),
      '---\nname: release-lint\ndescription: Original linked description\n---\n# Release\n'
    )
    const repo: Repo = {
      id: 'repo-1',
      path: repoRoot,
      displayName: 'Core Repo',
      badgeColor: '#000000',
      addedAt: 1
    }

    const passiveDir = join(globalAgentsDir, 'global-helper')
    const passiveFile = await writeSkill(
      passiveDir,
      '---\nname: global-helper\ndescription: Original passive description\n---\n# Helper\n'
    )

    const builtinDir = join(cursorBuiltinDir, 'runtime-tool')
    const builtinFile = await writeSkill(
      builtinDir,
      '---\nname: runtime-tool\ndescription: Original builtin description\n---\n# Builtin\n'
    )

    await expect(setSkillSummary('code-review', '   \r\n  ', userDataDir)).rejects.toThrow(/empty/)
    await expect(setSkillSummary('code-review', 'x'.repeat(201), userDataDir)).rejects.toThrow(
      /200/
    )

    await setSkillSummary('Code-Review', '  Short name summary\r\nwith newline  ', userDataDir)
    await setSkillSummary('own:code-review', 'Exact ID summary wins', userDataDir)
    await setSkillSummary('triage-notes', 'Private bot summary', userDataDir)
    await setSkillSummary('release-lint', 'Linked repo summary', userDataDir)
    await setSkillSummary('global-helper', 'Global passive summary', userDataDir)
    await setSkillSummary('runtime-tool', 'Built-in short summary', userDataDir)

    const stored = await readSkillSummaries(userDataDir)
    expect(stored.summaries['code-review']).toBe('Short name summary with newline')
    expect(stored.summaries['own:code-review']).toBe('Exact ID summary wins')

    const filesInUserData = await readdir(userDataDir)
    expect(filesInUserData.filter((name) => name.includes('.tmp'))).toEqual([])

    const mockDiscovery: SkillDiscoveryResult = {
      scannedAt: 0,
      sources: [
        {
          id: 'home-agents',
          label: 'Agent skills home',
          path: globalAgentsDir,
          sourceKind: 'home',
          providers: ['agent-skills'],
          owner: null,
          exists: true
        },
        {
          id: 'home-runtime-builtin',
          label: 'Runtime built-in',
          path: cursorBuiltinDir,
          sourceKind: 'bundled',
          providers: ['agent-skills'],
          owner: null,
          exists: true
        }
      ],
      skills: [
        {
          id: 'global-helper',
          name: 'global-helper',
          description: 'Original passive description',
          skillFilePath: passiveFile,
          directoryPath: passiveDir,
          sourceKind: 'home',
          sourceLabel: 'Agent skills home',
          rootPath: globalAgentsDir,
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'runtime-tool',
          name: 'runtime-tool',
          description: 'Original builtin description',
          skillFilePath: builtinFile,
          directoryPath: builtinDir,
          sourceKind: 'bundled',
          sourceLabel: 'Runtime built-in',
          rootPath: cursorBuiltinDir,
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        }
      ]
    }

    const inspected = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: ['repo-1'] },
      botHome: botHomeDir,
      repos: [repo],
      includeBuiltins: true,
      deps: {
        homeDir: rootDir,
        userDataPath: userDataDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery
      }
    })

    const codeReview = inspected.skills.find((s) => s.id === 'own:code-review')
    expect(codeReview?.shortDescription).toBe('Exact ID summary wins')
    expect(codeReview?.matchedSummaryKey).toBe('own:code-review')
    expect(codeReview?.description).toBe('Original vault description')

    expect(inspected.skills.find((s) => s.name === 'triage-notes')?.shortDescription).toBe(
      'Private bot summary'
    )
    expect(inspected.skills.find((s) => s.name === 'release-lint')?.shortDescription).toBe(
      'Linked repo summary'
    )
    expect(inspected.skills.find((s) => s.name === 'global-helper')?.shortDescription).toBe(
      'Global passive summary'
    )
    expect(inspected.builtins.find((s) => s.name === 'runtime-tool')?.shortDescription).toBe(
      'Built-in short summary'
    )

    expect(await removeSkillSummary('own:code-review', userDataDir)).toEqual({
      key: 'own:code-review',
      removed: true
    })
    expect(await removeSkillSummary('own:code-review', userDataDir)).toEqual({
      key: 'own:code-review',
      removed: false
    })

    const detail = await readBotSkillDetail({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: ['repo-1'] },
      botHome: botHomeDir,
      repos: [repo],
      skillId: 'own:code-review',
      deps: {
        homeDir: rootDir,
        userDataPath: userDataDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery
      }
    })
    expect(detail.shortDescription).toBe('Short name summary with newline')
    expect(detail.matchedSummaryKey).toBe('code-review')
    expect(detail.description).toBe('Original vault description')

    await writeFile(
      skillSummariesFilePath(userDataDir),
      JSON.stringify({ version: 1, summaries: { 'triage-notes': `${'z'.repeat(240)}\nextra` } }),
      'utf8'
    )
    expect((await readSkillSummaries(userDataDir)).summaries['triage-notes']).toBe('z'.repeat(200))

    // SKILL.md content and mtime on disk are NEVER modified
    expect(await readFile(mountedSkillFile, 'utf8')).toBe(beforeContent)
    expect((await stat(mountedSkillFile)).mtimeMs).toBe(beforeMtimeMs)
  })

  it('folds Codex official cached plugins (openai-*) into Tier 2 builtins while keeping third-party plugins passive', async () => {
    const codexCacheRoot = join(rootDir, 'home', '.codex', 'plugins', 'cache')
    const bundledDir = join(codexCacheRoot, 'openai-bundled', 'alpha', 'skills', 'bundled-helper')
    const curatedDir = join(
      codexCacheRoot,
      'openai-curated-remote',
      'beta',
      'skills',
      'curated-helper'
    )
    const primaryDir = join(
      codexCacheRoot,
      'openai-primary-runtime',
      'gamma',
      'skills',
      'runtime-helper'
    )
    const thirdPartyDir = join(codexCacheRoot, 'community-pack', 'delta', 'skills', 'custom-helper')

    const bundledFile = await writeSkill(
      bundledDir,
      '---\nname: bundled-helper\ndescription: Official bundled plugin skill\n---\n# Bundled\n'
    )
    const curatedFile = await writeSkill(
      curatedDir,
      '---\nname: curated-helper\ndescription: Official curated plugin skill\n---\n# Curated\n'
    )
    const primaryFile = await writeSkill(
      primaryDir,
      '---\nname: runtime-helper\ndescription: Official primary runtime plugin skill\n---\n# Runtime\n'
    )
    const thirdPartyFile = await writeSkill(
      thirdPartyDir,
      '---\nname: custom-helper\ndescription: Third-party plugin skill\n---\n# Third-party\n'
    )

    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath: '/srv/dev/.codex/plugins/cache/openai-bundled/p/skills/s/SKILL.md',
        directoryPath: '/srv/dev/.codex/plugins/cache/openai-bundled/p/skills/s',
        rootPath: '/srv/dev/.codex/plugins/cache/openai-bundled/p/skills'
      })
    ).toBe(true)
    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath:
          '\\\\?\\C:\\Home\\Dev\\.Codex\\Plugins\\Cache\\OpenAI-Curated-Remote\\p\\SKILL.md',
        directoryPath: 'C:\\Home\\Dev\\.Codex\\Plugins\\Cache\\OpenAI-Curated-Remote\\p',
        rootPath: 'C:\\Home\\Dev\\.Codex\\Plugins\\Cache\\OpenAI-Curated-Remote'
      })
    ).toBe(true)
    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath:
          'C:\\Home\\Dev\\.codex\\plugins\\cache\\openai-primary-runtime\\skills\\a\\SKILL.md',
        directoryPath: 'C:\\Home\\Dev\\.codex\\plugins\\cache\\openai-primary-runtime\\skills\\a',
        rootPath: 'C:\\Home\\Dev\\.codex\\plugins\\cache\\openai-primary-runtime\\skills'
      })
    ).toBe(true)
    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath: '.codex/plugins/cache/openai-bundled/skills/a/SKILL.md',
        directoryPath: '.codex/plugins/cache/openai-bundled/skills/a',
        rootPath: '.codex/plugins/cache/openai-bundled/skills'
      })
    ).toBe(true)
    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath: 'C:\\Home\\Dev\\.codex\\plugins\\cache\\acme-tools\\skills\\a\\SKILL.md',
        directoryPath: 'C:\\Home\\Dev\\.codex\\plugins\\cache\\acme-tools\\skills\\a',
        rootPath: 'C:\\Home\\Dev\\.codex\\plugins\\cache\\acme-tools\\skills'
      })
    ).toBe(false)
    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath: '/srv/dev/.codex/plugins/cache/my-openai-helper/skills/a/SKILL.md',
        directoryPath: '/srv/dev/.codex/plugins/cache/my-openai-helper/skills/a',
        rootPath: '/srv/dev/.codex/plugins/cache/my-openai-helper/skills'
      })
    ).toBe(false)
    expect(
      isCodexOfficialCachedPluginSkill({
        skillFilePath: '/tmp/foo.codex/plugins/cache/openai-bundled/skills/a/SKILL.md',
        directoryPath: '/tmp/foo.codex/plugins/cache/openai-bundled/skills/a',
        rootPath: '/tmp/foo.codex/plugins/cache/openai-bundled/skills'
      })
    ).toBe(false)

    const mockDiscovery: SkillDiscoveryResult = {
      scannedAt: 0,
      sources: [
        {
          id: 'codex-plugins',
          label: 'Codex plugins',
          path: codexCacheRoot,
          sourceKind: 'plugin',
          providers: ['codex'],
          owner: 'codex',
          exists: true
        }
      ],
      skills: [
        {
          id: 'bundled-helper',
          name: 'bundled-helper',
          description: 'Official bundled plugin skill',
          skillFilePath: bundledFile,
          directoryPath: bundledDir,
          sourceKind: 'plugin',
          sourceLabel: 'Codex plugins',
          rootPath: codexCacheRoot,
          providers: ['codex'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'curated-helper',
          name: 'curated-helper',
          description: 'Official curated plugin skill',
          skillFilePath: curatedFile,
          directoryPath: curatedDir,
          sourceKind: 'plugin',
          sourceLabel: 'Codex plugins',
          rootPath: codexCacheRoot,
          providers: ['codex'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'runtime-helper',
          name: 'runtime-helper',
          description: 'Official primary runtime plugin skill',
          skillFilePath: primaryFile,
          directoryPath: primaryDir,
          sourceKind: 'plugin',
          sourceLabel: 'Codex plugins',
          rootPath: codexCacheRoot,
          providers: ['codex'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'custom-helper',
          name: 'custom-helper',
          description: 'Third-party plugin skill',
          skillFilePath: thirdPartyFile,
          directoryPath: thirdPartyDir,
          sourceKind: 'plugin',
          sourceLabel: 'Codex plugins',
          rootPath: codexCacheRoot,
          providers: ['codex'],
          installed: true,
          updatedAt: 0
        }
      ]
    }

    const collapsed = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      includeBuiltins: false,
      deps: {
        homeDir: rootDir,
        userDataPath: userDataDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery
      }
    })
    expect(collapsed.skills.map((s) => `${s.name}:${s.source}`)).toEqual([
      'custom-helper:global-passive'
    ])
    expect(collapsed.builtinCount).toBe(3)
    expect(collapsed.builtins).toEqual([])

    const expanded = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      includeBuiltins: true,
      deps: {
        homeDir: rootDir,
        userDataPath: userDataDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery
      }
    })
    expect(expanded.builtins.map((s) => `${s.name}:${s.source}:${s.origin}`)).toEqual([
      'bundled-helper:builtin:runtime-bundled',
      'curated-helper:builtin:runtime-bundled',
      'runtime-helper:builtin:runtime-bundled'
    ])
  })

  it('serializes concurrent writes, refuses clobbering malformed JSON, and blocks reserved keys with null-proto maps', async () => {
    const empty = await readSkillSummaries(userDataDir)
    expect(Object.getPrototypeOf(empty.summaries)).toBeNull()

    // Concurrent writes must preserve all keys without lost updates
    await Promise.all([
      setSkillSummary('skill-a', 'Summary A', userDataDir),
      setSkillSummary('skill-b', 'Summary B', userDataDir),
      setSkillSummary('skill-c', 'Summary C', userDataDir)
    ])
    const afterConcurrent = await readSkillSummaries(userDataDir)
    expect(Object.getPrototypeOf(afterConcurrent.summaries)).toBeNull()
    expect(afterConcurrent.summaries).toEqual({
      'skill-a': 'Summary A',
      'skill-b': 'Summary B',
      'skill-c': 'Summary C'
    })

    // Reserved keys rejected on write and stripped defensively on read
    for (const bad of ['__proto__', 'constructor', 'prototype']) {
      await expect(setSkillSummary(bad, 'evil', userDataDir)).rejects.toThrow(/reserved/)
      await expect(removeSkillSummary(bad, userDataDir)).rejects.toThrow(/reserved/)
    }

    const filePath = skillSummariesFilePath(userDataDir)
    await writeFile(
      filePath,
      '{"version":1,"summaries":{"__proto__":"bad","constructor":"bad","prototype":"bad","safe-skill":"Safe"}}',
      'utf8'
    )
    const sanitized = await readSkillSummaries(userDataDir)
    expect(Object.getPrototypeOf(sanitized.summaries)).toBeNull()
    expect(Object.keys(sanitized.summaries)).toEqual(['safe-skill'])

    // Malformed JSON throws on write and NEVER clobbers the file on disk
    const corruptContent = '{"version": 1, "summaries": { broken json'
    await writeFile(filePath, corruptContent, 'utf8')
    await expect(setSkillSummary('new-skill', 'New summary', userDataDir)).rejects.toThrow(
      /invalid JSON/
    )
    await expect(removeSkillSummary('safe-skill', userDataDir)).rejects.toThrow(/invalid JSON/)
    expect(await readFile(filePath, 'utf8')).toBe(corruptContent)
  })

  it('refuses look-around sessions on setSummary/removeSummary RPCs and hits mount --summary when folder differs from SKILL.md name', async () => {
    const setMethod = BOT_CAPABILITIES_SKILL_METHODS.find(
      (method) => method.name === 'bots.capabilities.skills.setSummary'
    )!
    const removeMethod = BOT_CAPABILITIES_SKILL_METHODS.find(
      (method) => method.name === 'bots.capabilities.skills.removeSummary'
    )!

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context stub exercising refuseFromLook only
    const lookAroundContext = {
      pairedDeviceId: undefined,
      runtime: {
        lookAround: {
          botOfLook: (sessionId: string) =>
            sessionId === 'look-session-1' ? { id: 'bot-1' } : null
        }
      }
    } as unknown as RpcContext

    await expect(
      setMethod.handler(
        { callerSessionId: 'look-session-1', key: 'code-review', summary: 'Blocked' },
        lookAroundContext
      )
    ).rejects.toThrow(InvalidArgumentError)
    await expect(
      removeMethod.handler(
        { callerSessionId: 'look-session-1', key: 'code-review' },
        lookAroundContext
      )
    ).rejects.toThrow(InvalidArgumentError)

    // Vault folder name differs from SKILL.md frontmatter `name`: storing under `own:<skillId>` guarantees hit
    const vaultFolder = 'vault-folder-slug'
    await writeSkill(
      join(skillVaultDirectory(userDataDir), vaultFolder),
      '---\nname: Pretty Display Name\ndescription: Original long description\n---\n# Body\n'
    )
    await mountVaultSkillToBot({
      botHome: botHomeDir,
      skillId: vaultFolder,
      agent: 'codex',
      userDataPath: userDataDir
    })
    await setSkillSummary(`own:${vaultFolder}`, 'Mounted short summary', userDataDir)

    const inspected = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      deps: {
        homeDir: rootDir,
        userDataPath: userDataDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => ({ scannedAt: 0, sources: [], skills: [] })
      }
    })
    const mounted = inspected.skills.find((s) => s.id === `own:${vaultFolder}`)
    expect(mounted?.name).toBe('Pretty Display Name')
    expect(mounted?.shortDescription).toBe('Mounted short summary')
    expect(mounted?.matchedSummaryKey).toBe(`own:${vaultFolder}`)
  })
})
