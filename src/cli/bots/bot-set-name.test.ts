import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BOT_NAME_MAX_LENGTH, type BotAgent } from '../../shared/bot-types'
import { mergeBotAgentSetup } from '../../shared/bots/bot-agent-setup'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'
import { validateBotNameInput } from './bot-set-name'

type MockBot = {
  id: string
  name: string
  agent: BotAgent
  launch?: BotLaunch
}

describe('validateBotNameInput', () => {
  it('trims whitespace and supports Unicode, Chinese, punctuation, and Emoji', () => {
    expect(validateBotNameInput('  alpha-bot  ')).toBe('alpha-bot')
    expect(validateBotNameInput('  测试助手  ')).toBe('测试助手')
    expect(validateBotNameInput('Helper Bot 🚀 (v2)')).toBe('Helper Bot 🚀 (v2)')
    expect(validateBotNameInput('a'.repeat(BOT_NAME_MAX_LENGTH))).toBe(
      'a'.repeat(BOT_NAME_MAX_LENGTH)
    )
    expect(validateBotNameInput(`  ${'测'.repeat(BOT_NAME_MAX_LENGTH)}  `)).toBe(
      '测'.repeat(BOT_NAME_MAX_LENGTH)
    )
  })

  it('rejects empty, whitespace-only, overlong, and control-character names', () => {
    expect(() => validateBotNameInput('')).toThrow(/empty/i)
    expect(() => validateBotNameInput('   ')).toThrow(/empty/i)
    expect(() => validateBotNameInput('a'.repeat(BOT_NAME_MAX_LENGTH + 1))).toThrow(/64/)
    expect(() => validateBotNameInput('测'.repeat(BOT_NAME_MAX_LENGTH + 1))).toThrow(/64/)
    for (const bad of [
      'alpha\nbeta',
      '\nalpha',
      'alpha\n',
      'alpha\rbeta',
      'alpha\r\nbeta',
      'alpha\0beta',
      'alpha\tbeta',
      'alpha\x07beta',
      'alpha\x1fbeta',
      'alpha\x7fbeta',
      'alpha\u2028beta',
      'alpha\u2029beta'
    ]) {
      expect(() => validateBotNameInput(bad)).toThrow(/newlines or control characters/i)
    }
  })
})

describe('orca bot set --name', () => {
  it('renames bots via RPC, supports Unicode/UUID/idempotent no-op/combined edits, and handles validation, conflicts, and older hosts', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-name-'))
    const windows = process.platform === 'win32'
    const endpoint = windows
      ? `\\\\.\\pipe\\orca-bot-set-name-${randomUUID()}`
      : join(profile, 'runtime.sock')
    const runtimeId = 'bot-set-name-test-runtime'
    const alphaId = '11111111-1111-4111-8111-111111111111'
    const betaId = '22222222-2222-4222-8222-222222222222'
    const bots: MockBot[] = [
      {
        id: alphaId,
        name: 'alpha-bot',
        agent: 'claude',
        launch: { model: 'claude-sonnet-4-6', options: { effort: 'low' } }
      },
      {
        id: betaId,
        name: 'beta-bot',
        agent: 'codex'
      }
    ]
    let hostMode: 'ok' | 'host-name-taken' | 'older-method' | 'older-name-key' | 'older-setup-key' =
      'ok'
    const seenUpdates: BotUpdateParams[] = []

    const server = createServer((socket) => {
      socket.setEncoding('utf8')
      let input = ''
      socket.on('data', (chunk: string) => {
        input += chunk
        if (!input.endsWith('\n')) {
          return
        }
        const request: { id: string; method: string; params?: BotUpdateParams } = JSON.parse(input)
        const meta = { id: request.id, _meta: { runtimeId } }
        if (request.method === 'bots.list') {
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots } })}\n`)
          return
        }
        if (request.method === 'bots.update' && request.params) {
          seenUpdates.push(request.params)
          if (hostMode === 'older-method') {
            const error = { code: 'method_not_found', message: 'Unknown method bots.update' }
            socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
            return
          }
          if (hostMode === 'older-name-key') {
            const error = { code: 'invalid_argument', message: 'Unrecognized key: "name"' }
            socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
            return
          }
          if (hostMode === 'older-setup-key') {
            const error = { code: 'invalid_argument', message: 'Unrecognized key: "setupEdit"' }
            socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
            return
          }
          if (hostMode === 'host-name-taken') {
            const error = { code: 'bot_name_taken', message: 'bot_name_taken' }
            socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
            return
          }
          const target = bots.find((entry) => entry.id === request.params?.botId)
          if (!target) {
            const error = { code: 'bot_not_found', message: 'bot_not_found' }
            socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
            return
          }
          const { name, setupEdit } = request.params.updates
          if (
            name !== undefined &&
            bots.some(
              (entry) =>
                entry.id !== target.id && entry.name.toLowerCase() === name.trim().toLowerCase()
            )
          ) {
            const error = { code: 'bot_name_taken', message: 'bot_name_taken' }
            socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
            return
          }
          if (setupEdit) {
            const merged = mergeBotAgentSetup(target, setupEdit)
            if (!merged.ok) {
              const error = { code: 'invalid_argument', message: 'Invalid launch choice' }
              socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
              return
            }
            target.agent = merged.setup.agent ?? target.agent
            if (merged.setup.launch) {
              target.launch = merged.setup.launch
            } else {
              delete target.launch
            }
          }
          if (name !== undefined) {
            target.name = name.trim()
          }
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot: target } })}\n`)
          return
        }
        const error = { code: 'internal_error', message: 'Unexpected method' }
        socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
      })
    })

    const originalExitCode = process.exitCode
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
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
        stdout.mockClear()
        stderr.mockClear()
        await runCliMain(['bot', 'set', '--environment', 'local', '--json', ...args], profile)
        return {
          exitCode: process.exitCode ?? 0,
          payload: JSON.parse(stdout.mock.lastCall![0])
        }
      }

      const runText = async (...args: string[]) => {
        process.exitCode = undefined
        stdout.mockClear()
        stderr.mockClear()
        await runCliMain(['bot', 'set', '--environment', 'local', ...args], profile)
        return {
          exitCode: process.exitCode ?? 0,
          out: stdout.mock.lastCall?.[0] ?? '',
          err: stderr.mock.lastCall?.[0] ?? ''
        }
      }

      // 1. Rename English -> Chinese (trimmed) with --json envelope check.
      const renamedChinese = await runJson('--bot', 'alpha-bot', '--name', '  测试助手  ')
      expect(renamedChinese.exitCode).toBe(0)
      expect(renamedChinese.payload).toMatchObject({
        ok: true,
        _meta: { runtimeId },
        result: {
          botId: alphaId,
          previousName: 'alpha-bot',
          name: '测试助手',
          changed: true,
          bot: { id: alphaId, name: '测试助手', agent: 'claude' }
        }
      })
      expect(bots[0].name).toBe('测试助手')
      expect(bots[0].launch).toEqual({ model: 'claude-sonnet-4-6', options: { effort: 'low' } })

      // 2. Rename Chinese -> Unicode + Emoji via UUID lookup, checking text output.
      const renamedEmoji = await runText('--bot', alphaId, '--name', 'Helper Bot 🚀')
      expect(renamedEmoji.exitCode).toBe(0)
      expect(renamedEmoji.out).toBe('Updated bot "测试助手" to "Helper Bot 🚀".')
      expect(bots[0].name).toBe('Helper Bot 🚀')

      // 3. Idempotent no-op when trimmed new name equals current name: no RPC write.
      const updatesBeforeNoop = seenUpdates.length
      const noopJson = await runJson('--bot', 'Helper Bot 🚀', '--name', '  Helper Bot 🚀  ')
      expect(noopJson.exitCode).toBe(0)
      expect(noopJson.payload).toMatchObject({
        ok: true,
        _meta: { runtimeId },
        result: {
          botId: alphaId,
          previousName: 'Helper Bot 🚀',
          name: 'Helper Bot 🚀',
          changed: false,
          bot: { id: alphaId, name: 'Helper Bot 🚀' }
        }
      })
      expect(seenUpdates.length).toBe(updatesBeforeNoop)

      const noopText = await runText('--bot', alphaId, '--name', 'Helper Bot 🚀')
      expect(noopText.exitCode).toBe(0)
      expect(noopText.out).toBe('Bot "Helper Bot 🚀" is already named "Helper Bot 🚀".')
      expect(seenUpdates.length).toBe(updatesBeforeNoop)

      // 4. Case-only rename on the same bot is a real rename (not a self-conflict).
      const caseRename = await runJson('--bot', 'beta-bot', '--name', 'Beta-Bot')
      expect(caseRename.exitCode).toBe(0)
      expect(caseRename.payload).toMatchObject({
        ok: true,
        result: {
          botId: betaId,
          previousName: 'beta-bot',
          name: 'Beta-Bot',
          changed: true
        }
      })
      expect(bots[1].name).toBe('Beta-Bot')

      // 5. Combined --name + --effort: both apply atomically while --model stays unchanged.
      const combined = await runJson('--bot', alphaId, '--name', 'gamma-bot', '--effort', 'high')
      expect(combined.exitCode).toBe(0)
      expect(combined.payload).toMatchObject({
        ok: true,
        result: {
          botId: alphaId,
          previousName: 'Helper Bot 🚀',
          name: 'gamma-bot',
          changed: true,
          bot: {
            id: alphaId,
            name: 'gamma-bot',
            agent: 'claude',
            launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } }
          }
        }
      })
      expect(seenUpdates.at(-1)?.updates).toEqual({
        name: 'gamma-bot',
        setupEdit: { effort: 'high' }
      })

      // 6. Combined unchanged --name + --model: still applies --model, changed: true.
      const combinedSameName = await runText(
        '--bot',
        'gamma-bot',
        '--name',
        'gamma-bot',
        '--model',
        'claude-opus-4-6'
      )
      expect(combinedSameName.exitCode).toBe(0)
      expect(combinedSameName.out).toContain('Bot "gamma-bot" is already named "gamma-bot".')
      expect(combinedSameName.out).toContain('claude-opus-4-6')
      expect(bots[0].launch).toEqual({ model: 'claude-opus-4-6', options: { effort: 'high' } })

      // 7. Validation errors fail locally before any bots.update call.
      const updatesBeforeErrors = seenUpdates.length
      for (const badArgs of [
        ['--bot', 'gamma-bot'],
        ['--bot', 'gamma-bot', '--name', ''],
        ['--bot', 'gamma-bot', '--name', '   '],
        ['--bot', 'gamma-bot', '--name'],
        ['--bot', 'gamma-bot', '--name', 'a'.repeat(BOT_NAME_MAX_LENGTH + 1)],
        ['--bot', 'gamma-bot', '--name', 'line1\nline2'],
        ['--bot', 'gamma-bot', '--name', 'bad\0char']
      ]) {
        const res = await runJson(...badArgs)
        expect(res.exitCode).toBe(1)
        expect(res.payload).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
      }
      expect(seenUpdates.length).toBe(updatesBeforeErrors)

      // 8. Missing bot error.
      const missing = await runJson('--bot', 'missing-bot', '--name', 'new-name')
      expect(missing.exitCode).toBe(1)
      expect(missing.payload).toMatchObject({
        ok: false,
        error: {
          code: 'bot_not_found',
          message: expect.stringContaining('not found')
        }
      })

      // 9. Duplicate name conflict (case-insensitive) rejected without mutating either bot.
      const dup = await runJson('--bot', 'gamma-bot', '--name', 'BETA-BOT')
      expect(dup.exitCode).toBe(1)
      expect(dup.payload).toMatchObject({
        ok: false,
        error: {
          code: 'bot_name_taken',
          message: 'A bot named "BETA-BOT" already exists.'
        }
      })
      expect(bots[0].name).toBe('gamma-bot')
      expect(bots[1].name).toBe('Beta-Bot')

      // 10. Host-side race conflict maps bot_name_taken cleanly and preserves runtimeId.
      hostMode = 'host-name-taken'
      const raceDup = await runJson('--bot', 'gamma-bot', '--name', 'delta-bot')
      expect(raceDup.exitCode).toBe(1)
      expect(raceDup.payload).toMatchObject({
        ok: false,
        _meta: { runtimeId },
        error: {
          code: 'bot_name_taken',
          message: 'A bot named "delta-bot" already exists.'
        }
      })
      expect(bots[0].name).toBe('gamma-bot')

      // 11. Older / unsupported host rejections map to incompatible_runtime cleanly.
      hostMode = 'older-method'
      const olderMethod = await runJson('--bot', 'gamma-bot', '--name', 'delta-bot')
      expect(olderMethod.exitCode).toBe(1)
      expect(olderMethod.payload).toMatchObject({
        ok: false,
        error: { code: 'incompatible_runtime', message: expect.stringContaining('Update Orca') }
      })

      hostMode = 'older-name-key'
      const olderName = await runJson('--bot', 'gamma-bot', '--name', 'delta-bot')
      expect(olderName.exitCode).toBe(1)
      expect(olderName.payload).toMatchObject({
        ok: false,
        error: { code: 'incompatible_runtime', message: expect.stringContaining('Update Orca') }
      })

      hostMode = 'older-setup-key'
      const olderCombined = await runJson(
        '--bot',
        'gamma-bot',
        '--name',
        'delta-bot',
        '--agent',
        'codex'
      )
      expect(olderCombined.exitCode).toBe(1)
      expect(olderCombined.payload).toMatchObject({
        ok: false,
        error: { code: 'incompatible_runtime', message: expect.stringContaining('Update Orca') }
      })
      expect(bots[0].name).toBe('gamma-bot')
      expect(bots[0].agent).toBe('claude')
    } finally {
      process.exitCode = originalExitCode
      stdout.mockRestore()
      stderr.mockRestore()
      vi.unstubAllEnvs()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(profile, { recursive: true, force: true })
    }
  })
})
