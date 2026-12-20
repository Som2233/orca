import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { BotAgent } from '../../shared/bot-types'
import { mergeBotAgentSetup } from '../../shared/bots/bot-agent-setup'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'
import type { BotAvatarUploadParams, BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { resolveRuntimeMethodTimeoutMs } from '../runtime/connection/runtime-request-timeout'
import { runCliMain } from '../cli-main'
import { BOT_AVATAR_CLI_MAX_BYTES } from './bot-avatar-file'

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const

function makePng(width: number, height: number, totalBytes = 64): Buffer {
  const buf = Buffer.alloc(Math.max(33, totalBytes))
  PNG_SIGNATURE.forEach((byte, index) => {
    buf[index] = byte
  })
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

it('sends atomic setupEdit for agent/model/effort, handles resets and older-host refusal, and preserves state on refusal', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-test-runtime'
  const bot: { id: string; name: string; agent: BotAgent; launch?: BotLaunch } = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'pi',
    launch: { model: 'fixture/old-model', options: { effort: 'low' } }
  }
  let hostMode: 'ok' | 'refuse' | 'older-host' = 'ok'
  const seenUpdates: BotUpdateParams['updates'][] = []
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
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots: [bot] } })}\n`)
        return
      }
      if (request.method === 'bots.update' && request.params?.botId === bot.id) {
        seenUpdates.push(request.params.updates)
        if (hostMode === 'older-host') {
          const error = { code: 'invalid_argument', message: 'Unrecognized key: "setupEdit"' }
          socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
          return
        }
        const edit = request.params.updates.setupEdit
        if (edit && hostMode === 'ok') {
          const merged = mergeBotAgentSetup(bot, edit)
          if (merged.ok) {
            bot.agent = merged.setup.agent ?? bot.agent
            if (merged.setup.launch) {
              bot.launch = merged.setup.launch
            } else {
              delete bot.launch
            }
            socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot } })}\n`)
            return
          }
        }
      }
      const error = { code: 'internal_error', message: 'Fixture host refused the update' }
      socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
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

    const set = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain(
        ['bot', 'set', '--bot', bot.name, '--environment', 'local', '--json', ...args],
        profile
      )
      return JSON.parse(output.mock.lastCall![0])
    }

    await set('--model', 'fixture/new-model')
    expect(bot.launch).toEqual({ model: 'fixture/new-model', options: { effort: 'low' } })
    await set('--effort', 'high')
    expect(bot.launch).toEqual({ model: 'fixture/new-model', options: { effort: 'high' } })

    expect(await set('--effort', 'default')).toMatchObject({ ok: true })
    expect(bot.launch).toEqual({ model: 'fixture/new-model' })

    expect(await set('--model', 'DEFAULT')).toMatchObject({ ok: true })
    expect(bot.launch).toBeUndefined()

    expect(await set('--agent', 'codex', '--model', 'gpt-5.4', '--effort', 'high')).toMatchObject({
      ok: true,
      result: { bot: { agent: 'codex', launch: { model: 'gpt-5.4', options: { effort: 'high' } } } }
    })

    // Human output includes updated default scope, agent, and model.
    process.exitCode = undefined
    await runCliMain(
      ['bot', 'set', '--bot', bot.name, '--environment', 'local', '--agent', 'claude'],
      profile
    )
    expect(output.mock.lastCall![0]).toBe(
      "Updated Fixture bot's default for future chats and automations to claude with the default model. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn."
    )
    expect(bot).toMatchObject({ agent: 'claude' })
    expect(bot.launch).toBeUndefined()

    // Validation errors.
    expect(await set()).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(await set('--agent', 'bot')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('automations') }
    })
    expect(await set('--agent', 'not-a-real-agent')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('claude') }
    })
    for (const blank of ['', ' ']) {
      const invalidChoice = { ok: false, error: { code: 'invalid_argument' } }
      expect(await set('--agent', blank)).toMatchObject(invalidChoice)
      expect(await set('--model', blank, '--effort', 'medium')).toMatchObject(invalidChoice)
      expect(await set('--model', 'claude-sonnet-4-6', '--effort', blank)).toMatchObject(
        invalidChoice
      )
    }

    // Older paired host refusal: clear actionable update message and no unvalidated fallback write.
    const updatesBeforeOlder = seenUpdates.length
    hostMode = 'older-host'
    expect(await set('--agent', 'codex')).toMatchObject({
      ok: false,
      error: { code: 'incompatible_runtime', message: expect.stringContaining('Update Orca') }
    })
    expect(seenUpdates.length).toBe(updatesBeforeOlder + 1)
    expect(bot.agent).toBe('claude')

    // Host refusal leaves bot state unchanged.
    hostMode = 'refuse'
    expect(await set('--effort', 'medium')).toMatchObject({
      ok: false,
      error: { message: 'Fixture host refused the update' }
    })
    expect(bot).toMatchObject({ agent: 'claude' })
    expect(bot.launch).toBeUndefined()

    // RPC timeout extends to catalog timeout for setupEdit/agent/non-null launch, not unrelated edits.
    expect(
      resolveRuntimeMethodTimeoutMs(
        'bots.update',
        { updates: { setupEdit: { agent: 'codex' } } },
        15_000
      )
    ).toBe(AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS)
    expect(
      resolveRuntimeMethodTimeoutMs('bots.update', { updates: { launch: null } }, 15_000)
    ).toBe(15_000)

    const ev = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: 's-local' })
    const evFor = (remote: boolean) =>
      ev.envelopeFor('bots.update', { remote, mutation: true, requestId: undefined })
    expect(evFor(false)).toEqual({
      orchestrationCompatibilityEvidence: { agentSessionId: 's-local' }
    })
    expect(evFor(true)).toEqual({})
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

it('uploads square PNG avatars alone or with setupEdit, pre-flight validates before RPC, and maps host errors', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-avatar-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-avatar-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-avatar-test-runtime'
  const avatarEpoch = '22222222-2222-4222-8222-222222222222'
  const bot: {
    id: string
    name: string
    agent: BotAgent
    avatar: string | null
    avatarRevision?: number
    avatarRevisionEpoch?: string
    launch?: BotLaunch
  } = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'claude',
    avatar: 'mascot:A1'
  }
  let uploadMode: 'ok' | 'changed' | 'invalid' = 'ok'
  const seenUpdates: BotUpdateParams['updates'][] = []
  const seenUploads: BotAvatarUploadParams[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string; params?: Record<string, unknown> } =
        JSON.parse(input)
      const meta = { id: request.id, _meta: { runtimeId } }
      if (request.method === 'bots.list') {
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots: [bot] } })}\n`)
        return
      }
      if (request.method === 'bots.update') {
        const { params }: { params: BotUpdateParams } = JSON.parse(input)
        seenUpdates.push(params.updates)
        const edit = params.updates.setupEdit
        if (edit) {
          const merged = mergeBotAgentSetup(bot, edit)
          if (merged.ok) {
            bot.agent = merged.setup.agent ?? bot.agent
            if (merged.setup.launch) {
              bot.launch = merged.setup.launch
            } else {
              delete bot.launch
            }
            socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot } })}\n`)
            return
          }
        }
      }
      if (request.method === 'bots.avatar.upload') {
        const { params }: { params: BotAvatarUploadParams } = JSON.parse(input)
        seenUploads.push(params)
        if (uploadMode === 'changed') {
          socket.end(
            `${JSON.stringify({ ...meta, ok: false, error: { code: 'bot_avatar_changed', message: 'bot_avatar_changed' } })}\n`
          )
          return
        }
        if (uploadMode === 'invalid') {
          socket.end(
            `${JSON.stringify({ ...meta, ok: false, error: { code: 'bot_avatar_invalid', message: 'bot_avatar_invalid' } })}\n`
          )
          return
        }
        bot.avatar = `upload:rev-${seenUploads.length}`
        bot.avatarRevision = (bot.avatarRevision ?? 0) + 1
        bot.avatarRevisionEpoch = avatarEpoch
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot } })}\n`)
        return
      }
      socket.end(
        `${JSON.stringify({ ...meta, ok: false, error: { code: 'internal_error', message: 'Unexpected call' } })}\n`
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

    const setJson = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain(
        ['bot', 'set', '--bot', bot.name, '--environment', 'local', '--json', ...args],
        profile
      )
      return JSON.parse(output.mock.lastCall![0])
    }

    const setText = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain(
        ['bot', 'set', '--bot', bot.name, '--environment', 'local', ...args],
        profile
      )
      return String(output.mock.lastCall![0])
    }

    const png512 = makePng(512, 512)
    const png512Path = join(profile, 'avatar-512.png')
    await writeFile(png512Path, png512)

    // Avatar-only JSON upload: absent revision defaults to 0, omits epoch, and reports changed: true.
    expect(await setJson('--avatar', png512Path)).toMatchObject({
      ok: true,
      result: {
        botId: bot.id,
        previousName: bot.name,
        name: bot.name,
        changed: true,
        bot: { avatar: 'upload:rev-1', avatarRevision: 1 }
      }
    })
    expect(seenUpdates).toHaveLength(0)
    expect(seenUploads[0]).toEqual({
      botId: bot.id,
      png: png512.toString('base64'),
      expectedAvatarRevision: 0
    })

    // Avatar-only text output and epoch propagation on subsequent upload (2000x2000 boundary).
    const png2000 = makePng(2000, 2000)
    const png2000Path = join(profile, 'avatar-2000.png')
    await writeFile(png2000Path, png2000)
    expect(await setText('--avatar', png2000Path)).toBe("Set Fixture bot's picture.")
    expect(seenUploads[1]).toEqual({
      botId: bot.id,
      png: png2000.toString('base64'),
      expectedAvatarRevision: 1,
      expectedAvatarEpoch: avatarEpoch
    })

    // Exact CLI byte budget accepted.
    const exactBudgetPng = makePng(512, 512, BOT_AVATAR_CLI_MAX_BYTES)
    const exactBudgetPath = join(profile, 'exact-budget.png')
    await writeFile(exactBudgetPath, exactBudgetPng)
    expect(await setJson('--avatar', exactBudgetPath)).toMatchObject({ ok: true })

    // Combined launch flags + avatar: runs both RPCs and prints combined text output.
    const unicodeDir = join(profile, '测试 头像')
    await mkdir(unicodeDir, { recursive: true })
    const unicodePath = join(unicodeDir, '图标 01.png')
    await writeFile(unicodePath, png512)
    expect(
      await setText(
        '--agent',
        'codex',
        '--model',
        'gpt-5.4',
        '--effort',
        'high',
        '--avatar',
        unicodePath
      )
    ).toBe(
      "Updated Fixture bot's default for future chats and automations to codex with gpt-5.4 (effort high). On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.\nSet Fixture bot's picture."
    )
    expect(seenUpdates).toHaveLength(1)
    expect(seenUploads).toHaveLength(4)

    // Relative path with spaces and Chinese characters resolves against cwd.
    expect(await setJson('--avatar', join('测试 头像', '图标 01.png'))).toMatchObject({
      ok: true,
      result: { bot: { avatar: 'upload:rev-5' } }
    })

    // Combined launch flags + invalid avatar fails locally BEFORE bots.update is invoked.
    const updatesBeforeInvalid = seenUpdates.length
    const uploadsBeforeInvalid = seenUploads.length
    const badDimPath = join(profile, 'bad-dim.png')
    await writeFile(badDimPath, makePng(512, 600))
    expect(await setJson('--agent', 'claude', '--avatar', badDimPath)).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('512x600 px') }
    })
    expect(seenUpdates).toHaveLength(updatesBeforeInvalid)
    expect(seenUploads).toHaveLength(uploadsBeforeInvalid)

    // Missing/empty --avatar and missing all update flags fail locally.
    expect(await setJson()).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message:
          'Nothing to update. Pass at least one of --name, --avatar, --agent, --model, --effort, --primary, or --clear-primary.'
      }
    })
    for (const args of [['--avatar'], ['--avatar', ''], ['--avatar', '   ']]) {
      expect(await setJson(...args)).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: 'Missing --avatar <path-to-png>.' }
      })
    }

    // Local pre-flight rejections: missing file, directory, oversize, JPEG, non-PNG, empty, dimension bounds.
    const jpegPath = join(profile, 'photo.jpg')
    await writeFile(jpegPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    const textPath = join(profile, 'text.png')
    await writeFile(textPath, 'hello')
    const emptyPath = join(profile, 'empty.png')
    await writeFile(emptyPath, Buffer.alloc(0))
    const smallPath = join(profile, 'small.png')
    await writeFile(smallPath, makePng(256, 256))
    const largePath = join(profile, 'large.png')
    await writeFile(largePath, makePng(2048, 2048))
    const oversizePath = join(profile, 'oversize.png')
    await writeFile(oversizePath, makePng(512, 512, BOT_AVATAR_CLI_MAX_BYTES + 1))

    for (const [badPath, pattern] of [
      [join(profile, 'missing.png'), /file not found/i],
      [profile, /not a file/i],
      [oversizePath, /572 KB/i],
      [jpegPath, /JPEG/i],
      [textPath, /valid PNG/i],
      [emptyPath, /valid PNG/i],
      [smallPath, /256x256 px/],
      [largePath, /2048x2048 px/]
    ] as const) {
      expect(await setJson('--avatar', badPath)).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringMatching(pattern) }
      })
    }
    expect(seenUploads).toHaveLength(uploadsBeforeInvalid)

    // Concurrency conflict and host rejection error mapping.
    uploadMode = 'changed'
    expect(await setJson('--avatar', png512Path)).toMatchObject({
      ok: false,
      error: {
        code: 'bot_avatar_changed',
        message: expect.stringMatching(/changed while.*left untouched/i)
      }
    })

    uploadMode = 'invalid'
    expect(await setJson('--avatar', png512Path)).toMatchObject({
      ok: false,
      error: {
        code: 'bot_avatar_invalid',
        message: expect.stringMatching(/512.*2000 px.*572 KB/i)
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

it('combines --name and --avatar with strict preflight order, no same-name skip, and accurate changed status', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-name-avatar-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-name-avatar-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-name-avatar-test-runtime'
  const avatarEpoch = '33333333-3333-4333-8333-333333333333'
  const bots: {
    id: string
    name: string
    agent: BotAgent
    avatar: string | null
    avatarRevision?: number
    avatarRevisionEpoch?: string
  }[] = [
    { id: 'bot:alpha', name: 'Alpha', agent: 'claude', avatar: 'mascot:A1' },
    { id: 'bot:taken', name: 'Taken', agent: 'codex', avatar: 'mascot:B1' }
  ]
  let updateMode: 'ok' | 'race-name-taken' = 'ok'
  const rpcCalls: string[] = []
  const seenUpdates: BotUpdateParams[] = []
  const seenUploads: BotAvatarUploadParams[] = []

  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string; params?: Record<string, unknown> } =
        JSON.parse(input)
      rpcCalls.push(request.method)
      const meta = { id: request.id, _meta: { runtimeId } }
      if (request.method === 'bots.list') {
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots } })}\n`)
        return
      }
      if (request.method === 'bots.update') {
        const { params }: { params: BotUpdateParams } = JSON.parse(input)
        seenUpdates.push(params)
        if (updateMode === 'race-name-taken') {
          socket.end(
            `${JSON.stringify({ ...meta, ok: false, error: { code: 'bot_name_taken', message: 'bot_name_taken' } })}\n`
          )
          return
        }
        const target = bots.find((entry) => entry.id === params.botId)
        if (target && params.updates.name !== undefined) {
          target.name = params.updates.name
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot: target } })}\n`)
          return
        }
      }
      if (request.method === 'bots.avatar.upload') {
        const { params }: { params: BotAvatarUploadParams } = JSON.parse(input)
        seenUploads.push(params)
        const target = bots.find((entry) => entry.id === params.botId)
        if (target) {
          target.avatar = `upload:rev-${seenUploads.length}`
          target.avatarRevision = (target.avatarRevision ?? 0) + 1
          target.avatarRevisionEpoch = avatarEpoch
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot: target } })}\n`)
          return
        }
      }
      socket.end(
        `${JSON.stringify({ ...meta, ok: false, error: { code: 'internal_error', message: 'Unexpected call' } })}\n`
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

    const goodPng = makePng(512, 512)
    const goodPath = join(profile, 'good.png')
    await writeFile(goodPath, goodPng)
    const badPath = join(profile, 'bad.png')
    await writeFile(badPath, makePng(512, 600))

    const runJson = async (botSelector: string, ...args: string[]) => {
      process.exitCode = undefined
      rpcCalls.length = 0
      await runCliMain(
        ['bot', 'set', '--bot', botSelector, '--environment', 'local', '--json', ...args],
        profile
      )
      return JSON.parse(output.mock.lastCall![0])
    }

    const runText = async (botSelector: string, ...args: string[]) => {
      process.exitCode = undefined
      rpcCalls.length = 0
      await runCliMain(
        ['bot', 'set', '--bot', botSelector, '--environment', 'local', ...args],
        profile
      )
      return String(output.mock.lastCall![0])
    }

    // 1. --name New --avatar good.png: runs bots.update then bots.avatar.upload, reports changed: true.
    expect(await runJson('Alpha', '--name', 'Renamed', '--avatar', goodPath)).toMatchObject({
      ok: true,
      result: {
        botId: 'bot:alpha',
        previousName: 'Alpha',
        name: 'Renamed',
        changed: true,
        bot: { name: 'Renamed', avatar: 'upload:rev-1', avatarRevision: 1 }
      }
    })
    expect(rpcCalls).toEqual(['bots.list', 'bots.update', 'bots.avatar.upload'])
    expect(seenUpdates).toHaveLength(1)
    expect(seenUploads).toHaveLength(1)

    // Human-readable output for --name New --avatar good.png uses the new name for both lines.
    expect(await runText('Renamed', '--name', 'RenamedTwo', '--avatar', goodPath)).toBe(
      'Updated bot "Renamed" to "RenamedTwo".\nSet RenamedTwo\'s picture.'
    )
    expect(rpcCalls).toEqual(['bots.list', 'bots.update', 'bots.avatar.upload'])

    // 2. --name <same> --avatar good.png: must NOT early-exit; uploads avatar with changed: true.
    const updatesBeforeSameName = seenUpdates.length
    const uploadsBeforeSameName = seenUploads.length
    expect(await runJson('RenamedTwo', '--name', 'RenamedTwo', '--avatar', goodPath)).toMatchObject(
      {
        ok: true,
        result: {
          botId: 'bot:alpha',
          previousName: 'RenamedTwo',
          name: 'RenamedTwo',
          changed: true,
          bot: { name: 'RenamedTwo', avatar: 'upload:rev-3', avatarRevision: 3 }
        }
      }
    )
    expect(rpcCalls).toEqual(['bots.list', 'bots.avatar.upload'])
    expect(seenUpdates).toHaveLength(updatesBeforeSameName)
    expect(seenUploads).toHaveLength(uploadsBeforeSameName + 1)

    expect(await runText('RenamedTwo', '--name', 'RenamedTwo', '--avatar', goodPath)).toBe(
      'Bot "RenamedTwo" is already named "RenamedTwo".\nSet RenamedTwo\'s picture.'
    )
    expect(rpcCalls).toEqual(['bots.list', 'bots.avatar.upload'])

    // 3. --name Taken --avatar good.png: fails duplicate check with ZERO update and ZERO upload calls.
    const updatesBeforeTaken = seenUpdates.length
    const uploadsBeforeTaken = seenUploads.length
    expect(await runJson('RenamedTwo', '--name', 'Taken', '--avatar', goodPath)).toMatchObject({
      ok: false,
      error: {
        code: 'bot_name_taken',
        message: 'A bot named "Taken" already exists.'
      }
    })
    expect(rpcCalls).toEqual(['bots.list'])
    expect(seenUpdates).toHaveLength(updatesBeforeTaken)
    expect(seenUploads).toHaveLength(uploadsBeforeTaken)

    // Host-side name-taken race also aborts before bots.avatar.upload.
    updateMode = 'race-name-taken'
    expect(await runJson('RenamedTwo', '--name', 'RaceName', '--avatar', goodPath)).toMatchObject({
      ok: false,
      error: { code: 'bot_name_taken', message: 'A bot named "RaceName" already exists.' }
    })
    expect(rpcCalls).toEqual(['bots.list', 'bots.update'])
    expect(seenUploads).toHaveLength(uploadsBeforeTaken)
    updateMode = 'ok'

    // 4. --name New --avatar bad.png: fails locally BEFORE any RPC (zero list, update, or upload).
    const updatesBeforeBadPng = seenUpdates.length
    const uploadsBeforeBadPng = seenUploads.length
    expect(await runJson('RenamedTwo', '--name', 'FreshName', '--avatar', badPath)).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('512x600 px') }
    })
    expect(rpcCalls).toEqual([])
    expect(seenUpdates).toHaveLength(updatesBeforeBadPng)
    expect(seenUploads).toHaveLength(uploadsBeforeBadPng)

    // 5. Empty flags return the unified message without making any RPC.
    expect(await runJson('RenamedTwo')).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message:
          'Nothing to update. Pass at least one of --name, --avatar, --agent, --model, --effort, --primary, or --clear-primary.'
      }
    })
    expect(rpcCalls).toEqual([])
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})
