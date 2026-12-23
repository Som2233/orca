import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addCliRegistryEntry, readCliRegistry, removeCliRegistryEntry } from './cli-registry-store'
import {
  addBotCliAuthorization,
  appendBotAuthorizedCliInstructions,
  buildBotAuthorizedCliInstructions,
  readBotCliAllowlist,
  removeBotCliAuthorization
} from './bot-cli-allowlist-store'
import {
  clearCliProbeCaches,
  probeCliPresencePhase1,
  probeCliVersionsPhase2
} from './cli-tool-probe'

describe('CLI registry, bot allowlist, context injection, and 2-phase probing', () => {
  let rootDir: string
  let userDataDir: string
  let botHomeDir: string

  beforeEach(async () => {
    clearCliProbeCaches()
    rootDir = await mkdtemp(join(tmpdir(), 'orca-cli-tools-test-'))
    userDataDir = join(rootDir, 'userData')
    botHomeDir = join(rootDir, 'bot-home')
  })

  afterEach(async () => {
    clearCliProbeCaches()
    if (rootDir) {
      await rm(rootDir, { recursive: true, force: true })
    }
  })

  it('defaults to empty registry & allowlist and supports CRUD with validation', async () => {
    expect(await readCliRegistry(userDataDir)).toEqual({ version: 1, entries: [] })
    expect(await readBotCliAllowlist(botHomeDir)).toEqual({ version: 1, commands: [] })

    await expect(addCliRegistryEntry({ command: 'git; rm -rf /' }, userDataDir)).rejects.toThrow(
      /Invalid CLI command name/
    )

    await expect(addBotCliAuthorization(botHomeDir, 'jq', userDataDir)).rejects.toThrow(
      /not in the host CLI registry/
    )

    const gitEntry = await addCliRegistryEntry(
      {
        command: 'git',
        label: 'Git',
        description: 'Distributed version control',
        versionArgs: ['--version']
      },
      userDataDir
    )
    expect(gitEntry.command).toBe('git')

    await addCliRegistryEntry(
      { command: 'jq', label: 'jq', description: 'JSON processor' },
      userDataDir
    )

    const registry = await readCliRegistry(userDataDir)
    expect(registry.entries.map((entry) => entry.command)).toEqual(['git', 'jq'])

    const added = await addBotCliAuthorization(botHomeDir, 'git', userDataDir)
    expect(added.added).toBe(true)
    const duplicate = await addBotCliAuthorization(botHomeDir, 'git', userDataDir)
    expect(duplicate.added).toBe(false)

    expect(await readBotCliAllowlist(botHomeDir)).toEqual({ version: 1, commands: ['git'] })

    const removed = await removeBotCliAuthorization(botHomeDir, 'git')
    expect(removed).toEqual({ command: 'git', removed: true })
    expect(await readBotCliAllowlist(botHomeDir)).toEqual({ version: 1, commands: [] })

    const regRemoved = await removeCliRegistryEntry('jq', userDataDir)
    expect(regRemoved).toEqual({ command: 'jq', removed: true })
    expect((await readCliRegistry(userDataDir)).entries.map((entry) => entry.command)).toEqual([
      'git'
    ])
  })

  it('injects ONLY authorized CLIs into bot session instructions and injects nothing when empty', async () => {
    await addCliRegistryEntry(
      { command: 'git', label: 'Git', description: 'Version control CLI' },
      userDataDir
    )
    await addCliRegistryEntry(
      { command: 'gh', label: 'GitHub CLI', description: 'GitHub workflow CLI' },
      userDataDir
    )

    // Empty allowlist => zero prompt overhead
    expect(await buildBotAuthorizedCliInstructions(botHomeDir, userDataDir)).toBeNull()
    expect(await appendBotAuthorizedCliInstructions('Base prompt', botHomeDir, userDataDir)).toBe(
      'Base prompt'
    )

    await addBotCliAuthorization(botHomeDir, 'git', userDataDir)
    const injected = await appendBotAuthorizedCliInstructions(
      'Base prompt',
      botHomeDir,
      userDataDir
    )
    expect(injected).toContain('## Authorized Local CLI Tools')
    expect(injected).toContain('**Git** (`git`): Version control CLI')
    expect(injected).not.toContain('GitHub CLI')
    expect(injected).not.toContain('`gh`')
  })

  it('Phase 1 checks PATH presence with zero child processes, TTL cache, and home-path collapse', async () => {
    let clock = 1_000
    const homeDir = process.platform === 'win32' ? 'C:\\home\\demo' : '/home/demo'
    const gitBin =
      process.platform === 'win32' ? 'C:\\home\\demo\\bin\\git.exe' : '/home/demo/bin/git'

    const findCommands = vi.fn(async () => new Set(['git']))
    const resolveCommand = vi.fn(async (cmd: string) => (cmd === 'git' ? gitBin : null))

    const deps = {
      now: () => clock,
      homeDir,
      getEnv: async () => ({ PATH: '/bin' }),
      findCommands,
      resolveCommand
    }

    const first = await probeCliPresencePhase1(['git', 'jq'], { ttlMs: 20_000, deps })
    expect(first.get('git')?.present).toBe(true)
    expect(first.get('git')?.displayPath).toBe(
      process.platform === 'win32' ? '~\\bin\\git.exe' : '~/bin/git'
    )
    expect(first.get('jq')?.present).toBe(false)
    expect(findCommands).toHaveBeenCalledTimes(1)

    // Within TTL: served from cache
    clock += 5_000
    await probeCliPresencePhase1(['git', 'jq'], { ttlMs: 20_000, deps })
    expect(findCommands).toHaveBeenCalledTimes(1)

    // Manual refresh bypasses TTL
    await probeCliPresencePhase1(['git', 'jq'], { refresh: true, ttlMs: 20_000, deps })
    expect(findCommands).toHaveBeenCalledTimes(2)
  })

  it('Phase 2 runs opt-in version probes with absolute paths, timeout, sanitization, and <=3 concurrency', async () => {
    const absBin = (cmd: string) =>
      process.platform === 'win32' ? `C:\\tools\\${cmd}.exe` : `/usr/local/bin/${cmd}`

    let inFlight = 0
    let maxInFlight = 0
    const execFile = vi.fn(async (spec: { program: string; args: readonly string[] }) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 15))
      inFlight -= 1
      if (spec.program.includes('jq')) {
        return { code: null, stdout: '', stderr: '', timedOut: true }
      }
      return {
        code: 0,
        stdout: `\u001b[32m${spec.program} 1.2.3 --token=secret999\u001b[0m\nextra line`,
        stderr: '',
        timedOut: false
      }
    })

    const entries = ['git', 'gh', 'node', 'jq', 'curl'].map((command) => ({
      command,
      label: command,
      description: `${command} tool`,
      versionArgs: ['--version']
    }))

    const results = await probeCliVersionsPhase2(entries, {
      refresh: true,
      deps: {
        now: () => 5_000,
        getEnv: async () => ({ PATH: '/usr/local/bin' }),
        findCommands: async (cmds) => new Set(cmds),
        resolveCommand: async (cmd) => absBin(cmd),
        execFile
      }
    })

    expect(maxInFlight).toBeLessThanOrEqual(3)
    expect(execFile).toHaveBeenCalledTimes(5)
    for (const call of execFile.mock.calls) {
      expect(call[0].program).toMatch(/^(?:[A-Za-z]:\\|\/)/)
    }

    const gitRes = results.find((item) => item.command === 'git')
    expect(gitRes?.version).toContain('1.2.3 --token=[redacted]')
    expect(gitRes?.error).toBeNull()

    const jqRes = results.find((item) => item.command === 'jq')
    expect(jqRes?.version).toBeNull()
    expect(jqRes?.error).toBe('Version check timed out')
  })
})
