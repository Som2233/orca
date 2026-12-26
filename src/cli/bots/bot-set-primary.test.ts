import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BotAgent } from '../../shared/bot-types'
import { mergeBotAgentSetup } from '../../shared/bots/bot-agent-setup'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { normalizePrimaryBotId } from '../../shared/bots/bot-primary'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { parseArgs } from '../arguments/args'
import { runCliMain } from '../cli-main'
import { BOT_COMMAND_SPECS } from '../specs/bot'

type FixtureBot = {
  id: string
  name: string
  agent: BotAgent
  paused: boolean
  launch?: BotLaunch
}

describe('orca bot set --primary / --clear-primary', () => {
  it('declares booleanFlags on bot set spec so pre-command --primary does not consume command path', () => {
    const botSetSpec = BOT_COMMAND_SPECS.find(
      (spec) => spec.path.length === 2 && spec.path[0] === 'bot' && spec.path[1] === 'set'
    )
    expect(botSetSpec?.booleanFlags).toEqual(['primary', 'clear-primary'])
    expect(botSetSpec?.allowedFlags).toEqual(expect.arrayContaining(['primary', 'clear-primary']))

    const paths = BOT_COMMAND_SPECS.map((spec) => spec.path)
    const parsedPre = parseArgs(
      ['--primary', 'bot', 'set', '--bot', 'Alpha'],
      paths,
      BOT_COMMAND_SPECS
    )
    expect(parsedPre.commandPath).toEqual(['bot', 'set'])
    expect(parsedPre.flags.get('primary')).toBe(true)
    expect(parsedPre.flags.get('bot')).toBe('Alpha')

    const parsedPost = parseArgs(
      ['bot', 'set', '--bot', 'Alpha', '--clear-primary'],
      paths,
      BOT_COMMAND_SPECS
    )
    expect(parsedPost.commandPath).toEqual(['bot', 'set'])
    expect(parsedPost.flags.get('clear-primary')).toBe(true)
    expect(parsedPost.flags.get('bot')).toBe('Alpha')
  })

  it('supports setting, switching, idempotent repeats, clearing, combined updates, and error mapping', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-primary-'))
    const windows = process.platform === 'win32'
    const endpoint = windows
      ? `\\\\.\\pipe\\orca-bot-set-primary-${randomUUID()}`
      : join(profile, 'runtime.sock')
    const runtimeId = 'bot-set-primary-runtime'
    const bots: FixtureBot[] = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Alpha', agent: 'claude', paused: false },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Beta', agent: 'codex', paused: false }
    ]
    let primaryBotId: string | null = null
    let olderUiHost = false
    let uiSetCalls = 0

    const server = createServer((socket) => {
      socket.setEncoding('utf8')
      let input = ''
      socket.on('data', (chunk: string) => {
        input += chunk
        if (!input.endsWith('\n')) {
          return
        }
        const request: {
          id: string
          method: string
          params?: { primaryBotId?: unknown } & Partial<BotUpdateParams>
        } = JSON.parse(input)
        const meta = { id: request.id, _meta: { runtimeId } }
        if (request.method === 'bots.list') {
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots } })}\n`)
          return
        }
        if (request.method === 'ui.get') {
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { ui: { primaryBotId } } })}\n`)
          return
        }
        if (request.method === 'ui.set') {
          uiSetCalls += 1
          if (olderUiHost) {
            socket.end(
              `${JSON.stringify({
                ...meta,
                ok: false,
                error: { code: 'invalid_argument', message: "Unrecognized key: 'primaryBotId'" }
              })}\n`
            )
            return
          }
          primaryBotId = normalizePrimaryBotId(request.params?.primaryBotId)
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { ui: { primaryBotId } } })}\n`)
          return
        }
        if (request.method === 'bots.update') {
          const botId = request.params?.botId
          const updates = request.params?.updates
          const target = bots.find((entry) => entry.id === botId)
          if (target && updates?.setupEdit) {
            const merged = mergeBotAgentSetup(target, updates.setupEdit)
            if (merged.ok) {
              target.agent = merged.setup.agent ?? target.agent
              if (merged.setup.launch) {
                target.launch = merged.setup.launch
              } else {
                delete target.launch
              }
              socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot: target } })}\n`)
              return
            }
          }
        }
        socket.end(
          `${JSON.stringify({
            ...meta,
            ok: false,
            error: { code: 'internal_error', message: `Unhandled method ${request.method}` }
          })}\n`
        )
      })
    })

    const originalExitCode = process.exitCode
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubEnv('ORCA_USER_DATA_PATH', profile)
    vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
    vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)

    try {
      server.listen(endpoint)
      await once(server, 'listening')
      await writeFile(
        getRuntimeMetadataPath(profile),
        JSON.stringify({
          runtimeId,
          pid: process.pid,
          authToken: 'fixture',
          startedAt: 1,
          transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
        }),
        { mode: 0o600 }
      )

      const runJson = async (...args: string[]) => {
        process.exitCode = undefined
        await runCliMain(['bot', 'set', '--environment', 'local', '--json', ...args], profile)
        return JSON.parse(output.mock.lastCall![0])
      }
      const runText = async (...args: string[]): Promise<string> => {
        process.exitCode = undefined
        await runCliMain(['bot', 'set', '--environment', 'local', ...args], profile)
        return String(output.mock.lastCall![0])
      }

      // First set by name
      expect(await runJson('--bot', 'alpha', '--primary')).toMatchObject({
        ok: true,
        result: {
          bot: { id: bots[0]!.id, name: 'Alpha' },
          primaryBotId: bots[0]!.id,
          previousPrimaryBotId: null,
          isPrimary: true,
          primaryChanged: true,
          changed: true
        },
        _meta: { runtimeId }
      })
      expect(primaryBotId).toBe(bots[0]!.id)

      // Idempotent repeat by ID does not rewrite ui.set
      const setCallsBeforeRepeat = uiSetCalls
      expect(await runJson('--bot', bots[0]!.id, '--primary')).toMatchObject({
        ok: true,
        result: {
          primaryBotId: bots[0]!.id,
          previousPrimaryBotId: bots[0]!.id,
          isPrimary: true,
          primaryChanged: false,
          changed: false
        }
      })
      expect(uiSetCalls).toBe(setCallsBeforeRepeat)
      expect(await runText('--bot', 'Alpha', '--primary')).toBe('Alpha is already the primary bot.')

      // Switch to Beta (text output)
      expect(await runText('--bot', 'Beta', '--primary')).toBe('Set Beta as the primary bot.')
      expect(primaryBotId).toBe(bots[1]!.id)

      // Clear with non-matching --bot is idempotent and does not clear Beta
      const setCallsBeforeMismatchClear = uiSetCalls
      expect(await runJson('--bot', 'Alpha', '--clear-primary')).toMatchObject({
        ok: true,
        result: {
          bot: { id: bots[0]!.id, name: 'Alpha' },
          primaryBotId: bots[1]!.id,
          previousPrimaryBotId: bots[1]!.id,
          isPrimary: false,
          primaryChanged: false,
          changed: false
        }
      })
      expect(uiSetCalls).toBe(setCallsBeforeMismatchClear)
      expect(primaryBotId).toBe(bots[1]!.id)
      expect(await runText('--bot', 'Alpha', '--clear-primary')).toBe(
        'Alpha is not the primary bot.'
      )

      // Clear with unknown --bot throws instead of silently succeeding
      expect(await runJson('--bot', 'MissingBot', '--clear-primary')).toMatchObject({
        ok: false,
        error: {
          code: 'bot_not_found',
          message: `Bot "MissingBot" not found. Run 'orca bot list' to see available bots.`
        }
      })

      // Clear with matching --bot clears primary
      expect(await runText('--bot', 'Beta', '--clear-primary')).toBe('Cleared the primary bot.')
      expect(primaryBotId).toBeNull()

      // Standalone --clear-primary when already null is idempotent
      expect(await runJson('--clear-primary')).toMatchObject({
        ok: true,
        result: {
          primaryBotId: null,
          previousPrimaryBotId: null,
          isPrimary: false,
          primaryChanged: false,
          changed: false
        }
      })
      expect(await runText('--clear-primary')).toBe('No primary bot is set.')

      // Combined --agent + --model + --effort + --primary
      expect(
        await runJson(
          '--bot',
          'Alpha',
          '--agent',
          'codex',
          '--model',
          'gpt-5.4',
          '--effort',
          'high',
          '--primary'
        )
      ).toMatchObject({
        ok: true,
        result: {
          bot: {
            id: bots[0]!.id,
            agent: 'codex',
            launch: { model: 'gpt-5.4', options: { effort: 'high' } }
          },
          primaryBotId: bots[0]!.id,
          previousPrimaryBotId: null,
          isPrimary: true,
          primaryChanged: true,
          changed: true
        }
      })

      // Standalone --clear-primary without --bot clears active primary
      expect(await runJson('--clear-primary')).toMatchObject({
        ok: true,
        result: {
          primaryBotId: null,
          previousPrimaryBotId: bots[0]!.id,
          isPrimary: false,
          primaryChanged: true,
          changed: true
        }
      })
      expect(primaryBotId).toBeNull()

      // Validation errors
      expect(await runJson('--bot', 'Alpha', '--primary', '--clear-primary')).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'Cannot pass both --primary and --clear-primary.'
        }
      })
      expect(await runJson('--bot', 'Alpha', '--primary=invalid')).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: '--primary does not take a value.' }
      })
      expect(await runJson('--primary')).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: 'Missing required --bot' }
      })

      // Older host refusal maps unrecognized primaryBotId to incompatible_runtime
      olderUiHost = true
      expect(await runJson('--bot', 'Alpha', '--primary')).toMatchObject({
        ok: false,
        error: {
          code: 'incompatible_runtime',
          message: expect.stringContaining('Update Orca on that host')
        }
      })
    } finally {
      process.exitCode = originalExitCode
      output.mockRestore()
      vi.unstubAllEnvs()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(profile, { recursive: true })
    }
  })
})
