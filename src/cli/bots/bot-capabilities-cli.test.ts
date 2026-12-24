import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import { BOT_CAPABILITIES_COMMAND_SPECS } from '../specs/bot-capabilities'
import { BOT_CAPABILITIES_HANDLERS } from './bot-capabilities-cli'
import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'

function runSpec(argv: string[]) {
  const parsed = parseArgs(argv, undefined, BOT_CAPABILITIES_COMMAND_SPECS)
  const spec = BOT_CAPABILITIES_COMMAND_SPECS.find(
    (candidate) =>
      candidate.path.length <= parsed.commandPath.length &&
      candidate.path.every((segment, index) => segment === parsed.commandPath[index])
  )
  if (!spec) {
    throw new Error(`No spec matched ${argv.join(' ')}`)
  }
  const rest = parsed.commandPath.slice(spec.path.length)
  if (spec.positionalArgs) {
    spec.positionalArgs.forEach((argName, index) => {
      if (rest[index] !== undefined && !parsed.flags.has(argName)) {
        parsed.flags.set(argName, rest[index])
      }
    })
  }
  return { key: spec.path.join(' '), flags: parsed.flags, json: parsed.flags.has('json') }
}

describe('orca bot cli & orca bot skills CLI commands', () => {
  let stdoutChunks: string[]
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    stdoutChunks = []
    logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdoutChunks.push(`${args.map(String).join(' ')}\n`)
    })
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  function createContext(
    argv: string[],
    responses: Record<string, unknown>
  ): { key: string; ctx: HandlerContext; call: ReturnType<typeof vi.fn> } {
    const { key, flags, json } = runSpec(argv)
    const call = vi.fn(async (method: string) => ({
      requestId: 'req-1',
      result: responses[method]
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises client.call()
    const client = { call } as unknown as RuntimeClient
    return {
      key,
      call,
      ctx: {
        flags,
        json,
        cwd: process.cwd(),
        client
      }
    }
  }

  it('handles cli registry add, list, and rm in text and --json modes', async () => {
    const addRun = createContext(
      [
        'bot',
        'cli',
        'registry',
        'add',
        'jq',
        '--label',
        'jq',
        '--description',
        'JSON processor',
        '--version-args=--version'
      ],
      {
        'bots.capabilities.cliRegistry.add': {
          entry: {
            command: 'jq',
            label: 'jq',
            description: 'JSON processor',
            versionArgs: ['--version']
          }
        }
      }
    )
    await BOT_CAPABILITIES_HANDLERS[addRun.key](addRun.ctx)
    expect(addRun.call).toHaveBeenCalledWith('bots.capabilities.cliRegistry.add', {
      command: 'jq',
      label: 'jq',
      description: 'JSON processor',
      versionArgs: ['--version']
    })
    expect(stdoutChunks.join('')).toContain('Registered CLI tool jq.')

    stdoutChunks = []
    const listRun = createContext(['bot', 'cli', 'registry', 'list', '--json'], {
      'bots.capabilities.cliRegistry.list': {
        version: 1,
        entries: [{ command: 'jq', label: 'jq', description: 'JSON processor' }]
      }
    })
    await BOT_CAPABILITIES_HANDLERS[listRun.key](listRun.ctx)
    const parsed = JSON.parse(stdoutChunks.join(''))
    expect(parsed.result.entries[0].command).toBe('jq')

    stdoutChunks = []
    const rmRun = createContext(['bot', 'cli', 'registry', 'rm', 'jq'], {
      'bots.capabilities.cliRegistry.remove': { removed: true, command: 'jq' }
    })
    await BOT_CAPABILITIES_HANDLERS[rmRun.key](rmRun.ctx)
    expect(stdoutChunks.join('')).toContain('Removed CLI tool jq from registry.')
  })

  it('handles bot cli list, add, and rm with --bot selector', async () => {
    const botsResponse = {
      bots: [{ id: 'bot-alpha', name: 'Alpha', agent: 'codex' }],
      threadReplies: true
    }

    const addRun = createContext(['bot', 'cli', 'add', 'git', '--bot', 'Alpha'], {
      'bots.list': botsResponse,
      'bots.capabilities.cli.add': { command: 'git', added: true }
    })
    await BOT_CAPABILITIES_HANDLERS[addRun.key](addRun.ctx)
    expect(addRun.call).toHaveBeenCalledWith('bots.capabilities.cli.add', {
      botId: 'bot-alpha',
      command: 'git'
    })
    expect(stdoutChunks.join('')).toContain('Authorized git for this bot.')

    stdoutChunks = []
    const listRun = createContext(['bot', 'cli', 'list', '--bot', 'Alpha'], {
      'bots.list': botsResponse,
      'bots.capabilities.cli.list': {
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
    })
    await BOT_CAPABILITIES_HANDLERS[listRun.key](listRun.ctx)
    expect(stdoutChunks.join('')).toContain('git  [present]  ~/bin/git')

    stdoutChunks = []
    const rmRun = createContext(['bot', 'cli', 'rm', 'git', '--bot', 'Alpha', '--json'], {
      'bots.list': botsResponse,
      'bots.capabilities.cli.remove': { command: 'git', removed: true }
    })
    await BOT_CAPABILITIES_HANDLERS[rmRun.key](rmRun.ctx)
    expect(JSON.parse(stdoutChunks.join('')).result).toEqual({ command: 'git', removed: true })
  })

  it('handles bot skills vault list, list, add, and rm', async () => {
    const botsResponse = {
      bots: [{ id: 'bot-alpha', name: 'Alpha', agent: 'codex' }],
      threadReplies: true
    }

    const vaultRun = createContext(['bot', 'skills', 'vault', 'list'], {
      'bots.capabilities.skills.vaultList': {
        vaultDir: '~/userData/skill-vault',
        skills: [
          {
            id: 'code-review',
            name: 'code-review',
            description: 'Code review checklist',
            displayPath: '~/userData/skill-vault/code-review'
          }
        ]
      }
    })
    await BOT_CAPABILITIES_HANDLERS[vaultRun.key](vaultRun.ctx)
    expect(stdoutChunks.join('')).toContain('code-review  Code review checklist')

    stdoutChunks = []
    const addRun = createContext(['bot', 'skills', 'add', 'code-review', '--bot', 'Alpha'], {
      'bots.list': botsResponse,
      'bots.capabilities.skills.mount': {
        skillId: 'code-review',
        targetPath: '/bots/alpha/skills/code-review'
      }
    })
    await BOT_CAPABILITIES_HANDLERS[addRun.key](addRun.ctx)
    expect(stdoutChunks.join('')).toContain('Mounted skill code-review to this bot.')

    stdoutChunks = []
    const listRun = createContext(['bot', 'skills', 'list', '--bot', 'Alpha'], {
      'bots.list': botsResponse,
      'bots.capabilities.skills.list': {
        skills: [
          {
            id: 'own:code-review',
            name: 'code-review',
            description: 'Review diffs',
            source: 'bot-mounted',
            origin: 'bot-own',
            displayPath: '~/.orca/bots/alpha/skills/code-review',
            folderName: 'code-review',
            removable: true
          }
        ],
        builtins: [],
        builtinCount: 4
      }
    })
    await BOT_CAPABILITIES_HANDLERS[listRun.key](listRun.ctx)
    const listText = stdoutChunks.join('')
    expect(listText).toContain('code-review  [mounted]')
    expect(listText).toContain('4 built-in hidden')

    stdoutChunks = []
    const rmRun = createContext(['bot', 'skills', 'rm', 'code-review', '--bot', 'Alpha'], {
      'bots.list': botsResponse,
      'bots.capabilities.skills.unmount': { skillId: 'code-review', removed: true }
    })
    await BOT_CAPABILITIES_HANDLERS[rmRun.key](rmRun.ctx)
    expect(stdoutChunks.join('')).toContain('vault source preserved')
  })

  it('handles bot skills summary list/set/rm and bot skills add --summary in text and --json modes', async () => {
    const botsResponse = {
      bots: [{ id: 'bot-alpha', name: 'Alpha', agent: 'codex' }],
      threadReplies: true
    }

    const addWithSummary = createContext(
      ['bot', 'skills', 'add', 'code-review', '--bot', 'Alpha', '--summary', 'Quick PR checklist'],
      {
        'bots.list': botsResponse,
        'bots.capabilities.skills.mount': {
          skillId: 'code-review',
          targetPath: '/bots/alpha/skills/code-review',
          summary: 'Quick PR checklist'
        }
      }
    )
    await BOT_CAPABILITIES_HANDLERS[addWithSummary.key](addWithSummary.ctx)
    expect(addWithSummary.call).toHaveBeenCalledWith('bots.capabilities.skills.mount', {
      botId: 'bot-alpha',
      skillId: 'code-review',
      summary: 'Quick PR checklist'
    })
    expect(stdoutChunks.join('')).toContain('short summary saved')

    stdoutChunks = []
    const setRun = createContext(
      ['bot', 'skills', 'summary', 'set', 'code-review', 'Concise panel description'],
      {
        'bots.capabilities.skills.setSummary': {
          key: 'code-review',
          summary: 'Concise panel description'
        }
      }
    )
    await BOT_CAPABILITIES_HANDLERS[setRun.key](setRun.ctx)
    expect(setRun.call).toHaveBeenCalledWith('bots.capabilities.skills.setSummary', {
      key: 'code-review',
      summary: 'Concise panel description'
    })
    expect(stdoutChunks.join('')).toContain('Saved short summary for code-review.')

    stdoutChunks = []
    const listTextRun = createContext(['bot', 'skills', 'summary', 'list'], {
      'bots.capabilities.skills.listSummaries': {
        version: 1,
        summaries: { 'code-review': 'Concise panel description' }
      }
    })
    await BOT_CAPABILITIES_HANDLERS[listTextRun.key](listTextRun.ctx)
    expect(stdoutChunks.join('')).toContain('code-review  Concise panel description')

    stdoutChunks = []
    const listJsonRun = createContext(['bot', 'skills', 'summary', 'list', '--json'], {
      'bots.capabilities.skills.listSummaries': {
        version: 1,
        summaries: { 'code-review': 'Concise panel description' }
      }
    })
    await BOT_CAPABILITIES_HANDLERS[listJsonRun.key](listJsonRun.ctx)
    expect(JSON.parse(stdoutChunks.join('')).result).toEqual({
      version: 1,
      summaries: { 'code-review': 'Concise panel description' }
    })

    stdoutChunks = []
    const rmRun = createContext(['bot', 'skills', 'summary', 'rm', 'code-review', '--json'], {
      'bots.capabilities.skills.removeSummary': { key: 'code-review', removed: true }
    })
    await BOT_CAPABILITIES_HANDLERS[rmRun.key](rmRun.ctx)
    expect(rmRun.call).toHaveBeenCalledWith('bots.capabilities.skills.removeSummary', {
      key: 'code-review'
    })
    expect(JSON.parse(stdoutChunks.join('')).result).toEqual({
      key: 'code-review',
      removed: true
    })

    // Forwards callerSessionId when ORCA_AGENT_SESSION_ID is set so look-around guard can enforce read-only
    const previousSessionEnv = process.env.ORCA_AGENT_SESSION_ID
    process.env.ORCA_AGENT_SESSION_ID = 'sess-look-check'
    try {
      const setWithCaller = createContext(
        ['bot', 'skills', 'summary', 'set', 'code-review', 'Summary with caller'],
        {
          'bots.capabilities.skills.setSummary': {
            key: 'code-review',
            summary: 'Summary with caller'
          }
        }
      )
      await BOT_CAPABILITIES_HANDLERS[setWithCaller.key](setWithCaller.ctx)
      expect(setWithCaller.call).toHaveBeenCalledWith('bots.capabilities.skills.setSummary', {
        callerSessionId: 'sess-look-check',
        key: 'code-review',
        summary: 'Summary with caller'
      })

      const rmWithCaller = createContext(['bot', 'skills', 'summary', 'rm', 'code-review'], {
        'bots.capabilities.skills.removeSummary': { key: 'code-review', removed: true }
      })
      await BOT_CAPABILITIES_HANDLERS[rmWithCaller.key](rmWithCaller.ctx)
      expect(rmWithCaller.call).toHaveBeenCalledWith('bots.capabilities.skills.removeSummary', {
        callerSessionId: 'sess-look-check',
        key: 'code-review'
      })
    } finally {
      if (previousSessionEnv === undefined) {
        delete process.env.ORCA_AGENT_SESSION_ID
      } else {
        process.env.ORCA_AGENT_SESSION_ID = previousSessionEnv
      }
    }
  })
})
