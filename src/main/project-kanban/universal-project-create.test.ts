import fs from 'node:fs/promises'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { Repo } from '../../shared/repository/repo-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  createUniversalProject,
  validateUniversalProjectDirectoryPath
} from './universal-project-create'

function makeRuntimeStub(options?: { botsEnabled?: boolean; bots?: { id: string }[] }): {
  runtime: OrcaRuntimeService
  addRepo: ReturnType<typeof vi.fn>
  updateBot: ReturnType<typeof vi.fn>
} {
  const addRepo = vi.fn(
    async (repoPath: string, kind: 'git' | 'folder', _hostId?: string, displayName?: string) => {
      const repo: Repo = {
        id: 'repo-created',
        path: repoPath,
        displayName: displayName ?? path.basename(repoPath),
        badgeColor: '#6366f1',
        addedAt: 1,
        kind,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
      return repo
    }
  )
  const updateBot = vi.fn(async () => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unit test stub supplies every OrcaRuntimeService method called by createUniversalProject.
  const runtime = {
    addRepo,
    updateRepo: vi.fn(),
    listProjects: vi.fn(() => []),
    updateProject: vi.fn(),
    bots: {
      enabled: () => options?.botsEnabled ?? true,
      list: () => options?.bots ?? [],
      update: updateBot
    }
  } as unknown as OrcaRuntimeService
  return { runtime, addRepo, updateBot }
}

describe('createUniversalProject validation and git init fallback', () => {
  const tempDirs: string[] = []

  const makeTempDir = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'orca-universal-proj-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects Windows reserved device names (bare and with extensions, case-insensitive)', () => {
    const reserved = [
      'CON',
      'prn',
      'AUX',
      'nul',
      'COM1',
      'com9',
      'LPT1',
      'lpt9',
      'CON.txt',
      'nul.md'
    ]
    for (const name of reserved) {
      expect(() => validateUniversalProjectDirectoryPath(`C:\\projects\\${name}`, 'win32')).toThrow(
        /reserved Windows device name/i
      )
      expect(() => validateUniversalProjectDirectoryPath(`/tmp/projects/${name}`, 'linux')).toThrow(
        /reserved Windows device name/i
      )
    }
    expect(() =>
      validateUniversalProjectDirectoryPath('C:\\projects\\console-app', 'win32')
    ).not.toThrow()
  })

  it('rejects illegal characters, NUL bytes, and Windows drive-less root-relative paths', () => {
    expect(() => validateUniversalProjectDirectoryPath('C:\\projects\\bad\0name', 'win32')).toThrow(
      /illegal control characters/i
    )
    for (const bad of ['a<b', 'a>b', 'a:b', 'a"b', 'a|b', 'a?b', 'a*b']) {
      expect(() => validateUniversalProjectDirectoryPath(`C:\\projects\\${bad}`, 'win32')).toThrow(
        /illegal characters/i
      )
    }
    expect(() => validateUniversalProjectDirectoryPath('/foo', 'win32')).toThrow(
      /drive letter or UNC/i
    )
    expect(() => validateUniversalProjectDirectoryPath('\\foo', 'win32')).toThrow(
      /drive letter or UNC/i
    )
    expect(() => validateUniversalProjectDirectoryPath('C:relative', 'win32')).toThrow(
      /drive letter or UNC/i
    )
  })

  it('rejects an invalid bindBotId upfront with zero directory creation or store mutations', async () => {
    const base = makeTempDir()
    const targetDir = path.join(base, 'never-created-project')
    const { runtime, addRepo, updateBot } = makeRuntimeStub({
      botsEnabled: true,
      bots: [{ id: 'bot-existing' }]
    })

    await expect(
      createUniversalProject(runtime, {
        directoryPath: targetDir,
        displayName: 'Should Fail Early',
        initGit: true,
        createProjectMd: true,
        bindBotId: 'bot-missing'
      })
    ).rejects.toThrow(/Bot not found: bot-missing/i)

    expect(existsSync(targetDir)).toBe(false)
    expect(addRepo).not.toHaveBeenCalled()
    expect(updateBot).not.toHaveBeenCalled()
  })

  it('succeeds with initGit: true when git user.name and user.email are unset', async () => {
    const base = makeTempDir()
    const targetDir = path.join(base, 'fresh-git-project')
    const emptyGlobalConfig = path.join(base, 'empty-gitconfig')
    await fs.writeFile(emptyGlobalConfig, '', 'utf8')

    const prevGlobal = process.env.GIT_CONFIG_GLOBAL
    const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM
    const prevAuthorName = process.env.GIT_AUTHOR_NAME
    const prevAuthorEmail = process.env.GIT_AUTHOR_EMAIL
    const prevCommitterName = process.env.GIT_COMMITTER_NAME
    const prevCommitterEmail = process.env.GIT_COMMITTER_EMAIL

    process.env.GIT_CONFIG_GLOBAL = emptyGlobalConfig
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    delete process.env.GIT_AUTHOR_NAME
    delete process.env.GIT_AUTHOR_EMAIL
    delete process.env.GIT_COMMITTER_NAME
    delete process.env.GIT_COMMITTER_EMAIL

    try {
      const { runtime, addRepo } = makeRuntimeStub()
      const result = await createUniversalProject(runtime, {
        directoryPath: targetDir,
        displayName: 'Fresh Git Project',
        initGit: true,
        createProjectMd: true
      })

      expect(result.kind).toBe('git')
      expect(result.createdProjectMd).toBe(true)
      expect(addRepo).toHaveBeenCalledTimes(1)

      const { stdout } = await gitExecFileAsync(['log', '-1', '--format=%an|%ae|%s'], {
        cwd: targetDir,
        hostGit: true
      })
      expect(stdout.trim()).toBe('Orca|orca@localhost|Initial commit')
    } finally {
      if (prevGlobal === undefined) {
        delete process.env.GIT_CONFIG_GLOBAL
      } else {
        process.env.GIT_CONFIG_GLOBAL = prevGlobal
      }
      if (prevNoSystem === undefined) {
        delete process.env.GIT_CONFIG_NOSYSTEM
      } else {
        process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem
      }
      if (prevAuthorName !== undefined) {
        process.env.GIT_AUTHOR_NAME = prevAuthorName
      }
      if (prevAuthorEmail !== undefined) {
        process.env.GIT_AUTHOR_EMAIL = prevAuthorEmail
      }
      if (prevCommitterName !== undefined) {
        process.env.GIT_COMMITTER_NAME = prevCommitterName
      }
      if (prevCommitterEmail !== undefined) {
        process.env.GIT_COMMITTER_EMAIL = prevCommitterEmail
      }
    }
  })
})
