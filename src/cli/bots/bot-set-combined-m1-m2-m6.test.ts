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
import type { BotAvatarUploadParams, BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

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

type FixtureBot = {
  id: string
  name: string
  agent: BotAgent
  paused: boolean
  avatar: string | null
  avatarRevision?: number
  avatarRevisionEpoch?: string
  launch?: BotLaunch
}

describe('orca bot set M1+M2+M6 combined integration', () => {
  it('applies --name --avatar --agent --model --effort --primary together, prevents same-name early exit, and supports standalone --clear-primary', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-combined-'))
    const windows = process.platform === 'win32'
    const endpoint = windows
      ? `\\\\.\\pipe\\orca-bot-set-combined-${randomUUID()}`
      : join(profile, 'runtime.sock')
    const runtimeId = 'bot-set-combined-runtime'
    const avatarEpoch = '44444444-4444-4444-8444-444444444444'
    const bots: FixtureBot[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Alpha',
        agent: 'claude',
        paused: false,
        avatar: 'mascot:A1'
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Beta',
        agent: 'codex',
        paused: false,
        avatar: 'mascot:B1'
      }
    ]
    let primaryBotId: string | null = null
    const rpcCalls: string[] = []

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
        if (request.method === 'ui.get') {
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { ui: { primaryBotId } } })}\n`)
          return
        }
        if (request.method === 'ui.set') {
          primaryBotId = normalizePrimaryBotId(request.params?.primaryBotId)
          socket.end(`${JSON.stringify({ ...meta, ok: true, result: { ui: { primaryBotId } } })}\n`)
          return
        }
        if (request.method === 'bots.update') {
          const { params }: { params: BotUpdateParams } = JSON.parse(input)
          const target = bots.find((entry) => entry.id === params.botId)
          if (target) {
            if (params.updates.setupEdit) {
              const merged = mergeBotAgentSetup(target, params.updates.setupEdit)
              if (merged.ok) {
                target.agent = merged.setup.agent ?? target.agent
                if (merged.setup.launch) {
                  target.launch = merged.setup.launch
                } else {
                  delete target.launch
                }
              }
            }
            if (params.updates.name !== undefined) {
              target.name = params.updates.name
            }
            socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot: target } })}\n`)
            return
          }
        }
        if (request.method === 'bots.avatar.upload') {
          const { params }: { params: BotAvatarUploadParams } = JSON.parse(input)
          const target = bots.find((entry) => entry.id === params.botId)
          if (target) {
            target.avatar = `upload:rev-${(target.avatarRevision ?? 0) + 1}`
            target.avatarRevision = (target.avatarRevision ?? 0) + 1
            target.avatarRevisionEpoch = avatarEpoch
            socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot: target } })}\n`)
            return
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

      const avatarPath = join(profile, 'avatar.png')
      await writeFile(avatarPath, makePng(512, 512))

      const runJson = async (...args: string[]) => {
        process.exitCode = undefined
        rpcCalls.length = 0
        await runCliMain(['bot', 'set', '--environment', 'local', '--json', ...args], profile)
        return JSON.parse(output.mock.lastCall![0])
      }

      const runText = async (...args: string[]) => {
        process.exitCode = undefined
        rpcCalls.length = 0
        await runCliMain(['bot', 'set', '--environment', 'local', ...args], profile)
        return String(output.mock.lastCall![0])
      }

      // 1. Full M1+M2+M6 combo: --name + --avatar + --agent + --model + --effort + --primary + --json.
      expect(
        await runJson(
          '--bot',
          'Alpha',
          '--name',
          'Alpha Prime',
          '--avatar',
          avatarPath,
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
        _meta: { runtimeId },
        result: {
          botId: bots[0]!.id,
          previousName: 'Alpha',
          name: 'Alpha Prime',
          primaryBotId: bots[0]!.id,
          previousPrimaryBotId: null,
          isPrimary: true,
          primaryChanged: true,
          changed: true,
          bot: {
            id: bots[0]!.id,
            name: 'Alpha Prime',
            agent: 'codex',
            avatar: 'upload:rev-1',
            avatarRevision: 1,
            launch: { model: 'gpt-5.4', options: { effort: 'high' } }
          }
        }
      })
      expect(rpcCalls).toEqual([
        'bots.list',
        'bots.update',
        'bots.avatar.upload',
        'ui.get',
        'ui.set'
      ])
      expect(primaryBotId).toBe(bots[0]!.id)

      // 2. Standalone --clear-primary without --bot clears active primary.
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
      expect(rpcCalls).toEqual(['ui.get', 'ui.set'])
      expect(primaryBotId).toBeNull()

      // 3. Same-name --name + --primary must NOT early-exit in M1 noop branch.
      expect(
        await runJson('--bot', 'Alpha Prime', '--name', 'Alpha Prime', '--primary')
      ).toMatchObject({
        ok: true,
        result: {
          botId: bots[0]!.id,
          previousName: 'Alpha Prime',
          name: 'Alpha Prime',
          primaryBotId: bots[0]!.id,
          previousPrimaryBotId: null,
          isPrimary: true,
          primaryChanged: true,
          changed: true
        }
      })
      expect(rpcCalls).toEqual(['bots.list', 'ui.get', 'ui.set'])
      expect(primaryBotId).toBe(bots[0]!.id)

      // Same-name --name + --primary when already primary reports changed: false without writing ui.set.
      expect(
        await runJson('--bot', 'Alpha Prime', '--name', 'Alpha Prime', '--primary')
      ).toMatchObject({
        ok: true,
        result: {
          botId: bots[0]!.id,
          previousName: 'Alpha Prime',
          name: 'Alpha Prime',
          primaryBotId: bots[0]!.id,
          previousPrimaryBotId: bots[0]!.id,
          isPrimary: true,
          primaryChanged: false,
          changed: false
        }
      })
      expect(rpcCalls).toEqual(['bots.list', 'ui.get'])

      // Human text output for same-name --name + --clear-primary includes both name and primary lines.
      expect(
        await runText('--bot', 'Alpha Prime', '--name', 'Alpha Prime', '--clear-primary')
      ).toBe('Bot "Alpha Prime" is already named "Alpha Prime".\nCleared the primary bot.')
      expect(primaryBotId).toBeNull()

      // Standalone --clear-primary when already cleared is idempotent without calling bots.list or ui.set.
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
      expect(rpcCalls).toEqual(['ui.get'])

      // Unknown --bot aligns with custom bot_not_found error code.
      expect(await runJson('--bot', 'GhostBot', '--primary')).toMatchObject({
        ok: false,
        error: {
          code: 'bot_not_found',
          message: expect.stringContaining('GhostBot')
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
