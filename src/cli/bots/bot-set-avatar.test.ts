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
import type { BotAvatarUploadParams, BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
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

    // Avatar-only JSON upload: absent revision defaults to 0 and omits epoch.
    expect(await setJson('--avatar', png512Path)).toMatchObject({
      ok: true,
      result: { bot: { avatar: 'upload:rev-1', avatarRevision: 1 } }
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
