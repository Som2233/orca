import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import type { Repo } from '../../shared/repository/repo-types'
import type { SkillDiscoveryResult } from '../../shared/skills/discovery/skills'
import { BUNDLED_SKILL_SOURCES } from '../skills/bundled-skill-install/bundled-skill-sources'
import {
  inspectBotSkills,
  PIPELINE_DISCOVERY_ROOT_ID,
  readBotSkillDetail
} from './bot-skills-inspector'
import {
  listVaultSkills,
  mountVaultSkillToBot,
  skillVaultDirectory,
  unmountSkillFromBot
} from './skill-vault-store'

async function writeSkill(dir: string, markdown: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const filePath = join(dir, 'SKILL.md')
  await writeFile(filePath, markdown, 'utf8')
  return filePath
}

describe('skill vault mount/unmount and 4-tier bot skill inspection', () => {
  let rootDir: string
  let userDataDir: string
  let botHomeDir: string
  let globalAgentsDir: string
  let globalClaudeDir: string
  let pipelineDir: string
  let cursorBuiltinDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'orca-bot-skills-test-'))
    userDataDir = join(rootDir, 'userData')
    botHomeDir = join(rootDir, 'bot-home')
    globalAgentsDir = join(rootDir, 'home', '.agents', 'skills')
    globalClaudeDir = join(rootDir, 'home', '.claude', 'skills')
    pipelineDir = join(rootDir, 'home', '.orca', 'pipelines')
    cursorBuiltinDir = join(rootDir, 'home', '.cursor', 'skills-cursor')
    await mkdir(botHomeDir, { recursive: true })
  })

  afterEach(async () => {
    if (rootDir) {
      await rm(rootDir, { recursive: true, force: true })
    }
  })

  it('mounts from vault, mirrors to bot skills, unmounts cleanly, and preserves vault source', async () => {
    const vaultSkillDir = join(skillVaultDirectory(userDataDir), 'code-review')
    await writeSkill(
      vaultSkillDir,
      '---\nname: code-review\ndescription: Review diffs safely\ncli: git, gh\n---\n# Code review\n'
    )
    await writeFile(join(vaultSkillDir, 'checklist.md'), '- Check tests\n', 'utf8')

    const listed = await listVaultSkills({ userDataPath: userDataDir, homeDir: rootDir })
    expect(listed.skills.map((skill) => skill.id)).toEqual(['code-review'])

    await mountVaultSkillToBot({
      botHome: botHomeDir,
      skillId: 'code-review',
      agent: 'antigravity',
      userDataPath: userDataDir,
      platform: 'win32'
    })

    // Copied to botHome/skills/code-review AND mirrored to .agents/skills/code-review
    expect(await readFile(join(botHomeDir, 'skills', 'code-review', 'checklist.md'), 'utf8')).toBe(
      '- Check tests\n'
    )
    expect(
      (await lstat(join(botHomeDir, '.agents', 'skills', 'code-review', 'SKILL.md'))).isFile()
    ).toBe(true)

    const unmounted = await unmountSkillFromBot({
      botHome: botHomeDir,
      skillId: 'code-review',
      agent: 'antigravity',
      platform: 'win32'
    })
    expect(unmounted).toEqual({ skillId: 'code-review', removed: true })

    // Bot-side skill & copy mirror removed, vault source untouched!
    await expect(lstat(join(botHomeDir, 'skills', 'code-review'))).rejects.toThrow()
    await expect(lstat(join(botHomeDir, '.agents', 'skills', 'code-review'))).rejects.toThrow()
    expect((await lstat(join(vaultSkillDir, 'SKILL.md'))).isFile()).toBe(true)
  })

  it('rejects path traversal and invalid skill IDs on mount and unmount', async () => {
    for (const badId of ['../escape', 'nested/skill', 'nested\\skill', '.hidden', 'CON']) {
      await expect(
        mountVaultSkillToBot({
          botHome: botHomeDir,
          skillId: badId,
          userDataPath: userDataDir
        })
      ).rejects.toThrow(/Invalid skill ID/)
      await expect(
        unmountSkillFromBot({
          botHome: botHomeDir,
          skillId: badId
        })
      ).rejects.toThrow(/Invalid skill ID/)
    }
  })

  it('classifies 4 tiers accurately: SHA-256 Orca bundled, name collision, Windows copy dedup, agent filter, pipeline exclusion', async () => {
    // Tier 4: Bot-mounted skill in botHome/skills + Windows Antigravity copy in .agents/skills
    const vaultSkillDir = join(skillVaultDirectory(userDataDir), 'release-check')
    await writeSkill(
      vaultSkillDir,
      '---\nname: release-check\ndescription: Release gate\nrequires_cli:\n  - git\n  - "bad;cmd"\n---\n# Release check\n'
    )
    await mountVaultSkillToBot({
      botHome: botHomeDir,
      skillId: 'release-check',
      agent: 'antigravity',
      userDataPath: userDataDir,
      platform: 'win32'
    })

    // Tier 1: Real Orca bundled skill (matching SHA-256 digest!)
    const bundledSource = BUNDLED_SKILL_SOURCES.find((source) => source.name === 'orca-cli')!
    const realOrcaDir = join(globalAgentsDir, 'orca-cli')
    const realOrcaFile = await writeSkill(realOrcaDir, bundledSource.text)

    // Tier 3 collision test: Custom skill with SAME alias/name as Orca bundled skill, DIFFERENT digest
    const customSameNameDir = join(globalAgentsDir, 'computer-use')
    const customSameNameFile = await writeSkill(
      customSameNameDir,
      '---\nname: computer-use\ndescription: Custom user skill with colliding name\n---\n# Custom\n'
    )

    // Tier 3 agent filter test: Claude-only global skill (should be excluded for codex/antigravity!)
    const claudeOnlyDir = join(globalClaudeDir, 'claude-only-skill')
    const claudeOnlyFile = await writeSkill(
      claudeOnlyDir,
      '---\nname: claude-only-skill\ndescription: Only Claude reads this\n---\n# Claude\n'
    )

    // Tier 2: Runtime built-in skill
    const runtimeBuiltinDir = join(globalAgentsDir, '.system-skill')
    const runtimeBuiltinFile = await writeSkill(
      runtimeBuiltinDir,
      '---\nname: system-builtin\ndescription: Runtime built-in\n---\n# System\n'
    )

    // Pipeline Library skill (must be excluded via PIPELINE_DISCOVERY_ROOT_ID!)
    const pipelineSkillDir = join(pipelineDir, 'deploy-pipeline')
    const pipelineSkillFile = await writeSkill(
      pipelineSkillDir,
      '---\nname: deploy-pipeline\ndescription: Pipeline workflow\n---\n# Pipeline\n'
    )

    // Simulated Windows copy-mode duplicate discovered under botHome/.agents/skills
    const botAgentsCopyDir = join(botHomeDir, '.agents', 'skills', 'release-check')
    const botAgentsCopyFile = join(botAgentsCopyDir, 'SKILL.md')
    const botAgentsRoot = join(botHomeDir, '.agents', 'skills')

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
          id: 'home-claude',
          label: 'Claude home',
          path: globalClaudeDir,
          sourceKind: 'home',
          providers: ['claude'],
          owner: 'claude',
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
        },
        {
          id: PIPELINE_DISCOVERY_ROOT_ID,
          label: 'Orca pipelines',
          path: pipelineDir,
          sourceKind: 'home',
          providers: ['agent-skills'],
          owner: null,
          exists: true
        },
        {
          id: 'repo-agents-bot',
          label: 'Bot .agents',
          path: botAgentsRoot,
          sourceKind: 'repo',
          providers: ['agent-skills'],
          owner: null,
          exists: true
        }
      ],
      skills: [
        {
          id: 'orca-cli',
          name: 'orca-cli',
          description: 'Orca CLI',
          skillFilePath: realOrcaFile,
          directoryPath: realOrcaDir,
          sourceKind: 'home',
          sourceLabel: 'Agent skills home',
          rootPath: globalAgentsDir,
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'computer-use',
          name: 'computer-use',
          description: 'Custom user skill with colliding name',
          skillFilePath: customSameNameFile,
          directoryPath: customSameNameDir,
          sourceKind: 'home',
          sourceLabel: 'Agent skills home',
          rootPath: globalAgentsDir,
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'claude-only-skill',
          name: 'claude-only-skill',
          description: 'Only Claude reads this',
          skillFilePath: claudeOnlyFile,
          directoryPath: claudeOnlyDir,
          sourceKind: 'home',
          sourceLabel: 'Claude home',
          rootPath: globalClaudeDir,
          providers: ['claude'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'system-builtin',
          name: 'system-builtin',
          description: 'Runtime built-in',
          skillFilePath: runtimeBuiltinFile,
          directoryPath: runtimeBuiltinDir,
          sourceKind: 'bundled',
          sourceLabel: 'Runtime built-in',
          rootPath: cursorBuiltinDir,
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'deploy-pipeline',
          name: 'deploy-pipeline',
          description: 'Pipeline workflow',
          skillFilePath: pipelineSkillFile,
          directoryPath: pipelineSkillDir,
          sourceKind: 'home',
          sourceLabel: 'Orca pipelines',
          rootPath: pipelineDir,
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        },
        {
          id: 'release-check-copy',
          name: 'release-check',
          description: 'Release gate',
          skillFilePath: botAgentsCopyFile,
          directoryPath: `\\\\?\\${botAgentsCopyDir}`,
          sourceKind: 'repo',
          sourceLabel: 'Bot .agents',
          rootPath: botAgentsRoot,
          rootPaths: [`\\\\?\\${botAgentsRoot}`],
          providers: ['agent-skills'],
          installed: true,
          updatedAt: 0
        }
      ]
    }

    const withoutBuiltins = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'antigravity', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      includeBuiltins: false,
      deps: {
        homeDir: rootDir,
        platform: 'win32',
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery
      }
    })

    // Builtins hidden when includeBuiltins: false, count = 2 (orca-cli + system-builtin)
    expect(withoutBuiltins.builtinCount).toBe(2)
    expect(withoutBuiltins.builtins).toEqual([])

    // Visible active skills: release-check (Tier 4, NOT double-counted!) + computer-use (Tier 3 custom collision!)
    // claude-only-skill excluded by isNativeChatSkillForAgent, deploy-pipeline excluded by PIPELINE_DISCOVERY_ROOT_ID
    expect(withoutBuiltins.skills.map((s) => `${s.name}:${s.source}`)).toEqual([
      'release-check:bot-mounted',
      'computer-use:global-passive'
    ])
    expect(withoutBuiltins.skills[0].removable).toBe(true)
    expect(withoutBuiltins.skills[0].mountedFromVault).toBe(true)
    expect(withoutBuiltins.skills[1].removable).toBe(false)

    // With includeBuiltins: true
    const withBuiltins = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'antigravity', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      includeBuiltins: true,
      deps: {
        homeDir: rootDir,
        platform: 'win32',
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery
      }
    })
    expect(withBuiltins.builtins.map((s) => `${s.name}:${s.origin}`)).toEqual([
      'orca-cli:orca-bundled',
      'system-builtin:runtime-bundled'
    ])

    // Detail preview extracts validated CLI hints and checks presence ONLY (Phase 1)
    const findCommands = vi.fn(async () => new Set(['git']))
    const resolveCommand = vi.fn(async () =>
      process.platform === 'win32' ? 'C:\\tools\\git.exe' : '/usr/bin/git'
    )
    const detail = await readBotSkillDetail({
      bot: { id: 'bot-1', agent: 'antigravity', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      skillId: 'own:release-check',
      deps: {
        homeDir: rootDir,
        platform: 'win32',
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => mockDiscovery,
        probeCliDeps: {
          homeDir: rootDir,
          getEnv: async () => ({ PATH: '/usr/bin' }),
          findCommands,
          resolveCommand
        }
      }
    })
    expect(detail.content).toContain('# Release check')
    expect(detail.truncated).toBe(false)
    expect(detail.cliHints).toEqual([
      {
        command: 'git',
        present: true,
        resolvedPath: process.platform === 'win32' ? 'C:\\tools\\git.exe' : '/usr/bin/git'
      }
    ])
  })

  it('refuses to overwrite or unmount native private skills not mounted from the skill vault', async () => {
    const nativeDir = join(botHomeDir, 'skills', 'native-private')
    await writeSkill(
      nativeDir,
      '---\nname: native-private\ndescription: Authored directly in bot home\n---\n# Native\n'
    )

    const vaultSkillDir = join(skillVaultDirectory(userDataDir), 'native-private')
    await writeSkill(
      vaultSkillDir,
      '---\nname: native-private\ndescription: Vault version\n---\n# Vault\n'
    )

    // Refuses to mount/overwrite native private skill
    await expect(
      mountVaultSkillToBot({
        botHome: botHomeDir,
        skillId: 'native-private',
        agent: 'codex',
        userDataPath: userDataDir
      })
    ).rejects.toThrow(/native private skill/)
    expect(await readFile(join(nativeDir, 'SKILL.md'), 'utf8')).toContain('# Native')

    // Refuses to unmount/delete native private skill
    await expect(
      unmountSkillFromBot({
        botHome: botHomeDir,
        skillId: 'native-private',
        agent: 'codex'
      })
    ).rejects.toThrow(/not mounted from the skill vault/)
    expect(await readFile(join(nativeDir, 'SKILL.md'), 'utf8')).toContain('# Native')

    // Inspector marks native private skill as non-removable
    const inspected = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: [] },
      botHome: botHomeDir,
      repos: [],
      deps: {
        homeDir: rootDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => ({ scannedAt: 0, sources: [], skills: [] })
      }
    })
    const nativeEntry = inspected.skills.find((item) => item.name === 'native-private')
    expect(nativeEntry?.mountedFromVault).toBe(false)
    expect(nativeEntry?.removable).toBe(false)
  })

  it('rejects both file symlinks and directory symlinks inside a vault skill', async () => {
    const outsideFile = join(rootDir, 'outside.txt')
    const outsideDir = join(rootDir, 'outside-dir')
    await writeFile(outsideFile, 'secret', 'utf8')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'data.txt'), 'secret-dir', 'utf8')

    // Directory symlink inside vault skill (junction on win32 works without elevation)
    const dirLinkSkill = join(skillVaultDirectory(userDataDir), 'has-dir-link')
    await writeSkill(dirLinkSkill, '---\nname: has-dir-link\ndescription: Test\n---\n# Body\n')
    await symlink(
      outsideDir,
      join(dirLinkSkill, 'linked-sub'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(
      mountVaultSkillToBot({
        botHome: botHomeDir,
        skillId: 'has-dir-link',
        userDataPath: userDataDir
      })
    ).rejects.toThrow(/disallowed symlink/)

    // File symlink inside vault skill (skip only if OS denies unprivileged file symlinks)
    const fileLinkSkill = join(skillVaultDirectory(userDataDir), 'has-file-link')
    await writeSkill(fileLinkSkill, '---\nname: has-file-link\ndescription: Test\n---\n# Body\n')
    let fileSymlinkCreated = true
    try {
      await symlink(outsideFile, join(fileLinkSkill, 'linked.txt'), 'file')
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EPERM') {
        fileSymlinkCreated = false
      } else {
        throw error
      }
    }
    if (fileSymlinkCreated) {
      await expect(
        mountVaultSkillToBot({
          botHome: botHomeDir,
          skillId: 'has-file-link',
          userDataPath: userDataDir
        })
      ).rejects.toThrow(/disallowed symlink/)
    }
  })

  it('reads nested linked project skills with custom frontmatter names accurately for preview and cliHints', async () => {
    const repoRoot = join(rootDir, 'linked-repo')
    const nestedSkillDir = join(repoRoot, '.agents', 'skills', 'team', 'deep-folder')
    await writeSkill(
      nestedSkillDir,
      '---\nname: custom-nested-skill\ndescription: Nested repo skill\nrequires_cli:\n  - git\n---\n# Nested Skill Body\n'
    )

    const repo: Repo = {
      id: 'repo-nested',
      path: repoRoot,
      displayName: 'Linked Repo',
      badgeColor: '#000000',
      addedAt: 1
    }

    const inspected = await inspectBotSkills({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: ['repo-nested'] },
      botHome: botHomeDir,
      repos: [repo],
      deps: {
        homeDir: rootDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => ({ scannedAt: 0, sources: [], skills: [] })
      }
    })

    const linkedEntry = inspected.skills.find((item) => item.name === 'custom-nested-skill')
    expect(linkedEntry).toBeDefined()
    expect(linkedEntry?.origin).toBe('linked-project')
    expect(linkedEntry?.displayPath).toContain('deep-folder')

    const detail = await readBotSkillDetail({
      bot: { id: 'bot-1', agent: 'codex', skillProjects: ['repo-nested'] },
      botHome: botHomeDir,
      repos: [repo],
      skillId: linkedEntry!.id,
      deps: {
        homeDir: rootDir,
        linkedSkillsFolder: join(rootDir, 'linked'),
        discoverSkills: async () => ({ scannedAt: 0, sources: [], skills: [] }),
        probeCliDeps: {
          homeDir: rootDir,
          getEnv: async () => ({ PATH: '/usr/bin' }),
          findCommands: async () => new Set(['git']),
          resolveCommand: async () =>
            process.platform === 'win32' ? 'C:\\tools\\git.exe' : '/usr/bin/git'
        }
      }
    })
    expect(detail.content).toContain('# Nested Skill Body')
    expect(detail.cliHints.map((hint) => hint.command)).toEqual(['git'])
  })
})
