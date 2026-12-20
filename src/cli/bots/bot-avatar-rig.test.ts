import { basename } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'
import {
  BOT_AVATAR_RIG_HANDLERS,
  loadLocalAvatarRigDirectory,
  type LocalRigFsOps
} from './bot-avatar-rig'

function syntheticPng(width = 64, height = 64): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
}

function makeVirtualRigFs(
  entries: Record<string, Buffer | string>,
  options?: { symlinks?: Set<string>; realpaths?: Record<string, string> }
): LocalRigFsOps {
  return {
    lstat: async (p) => {
      const name = basename(p)
      if (options?.symlinks?.has(name)) {
        return {
          isDirectory: () => false,
          isFile: () => false,
          isSymbolicLink: () => true,
          size: 0
        }
      }
      if (name === 'demo-rig') {
        return {
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
          size: 0
        }
      }
      const entry = entries[name]
      if (entry === undefined) {
        throw new Error('ENOENT')
      }
      const size = typeof entry === 'string' ? Buffer.byteLength(entry, 'utf8') : entry.byteLength
      return {
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
        size
      }
    },
    realpath: async (p) => {
      const name = basename(p)
      if (options?.realpaths?.[name]) {
        return options.realpaths[name]
      }
      return name === 'demo-rig' ? '/virtual/demo-rig' : `/virtual/demo-rig/${name}`
    },
    readFileText: async (p) => {
      const entry = entries[basename(p)]
      if (entry === undefined) {
        throw new Error('ENOENT')
      }
      return typeof entry === 'string' ? entry : entry.toString('utf8')
    },
    readFileBytes: async (p) => {
      const entry = entries[basename(p)]
      if (entry === undefined) {
        throw new Error('ENOENT')
      }
      return typeof entry === 'string' ? Buffer.from(entry, 'utf8') : entry
    }
  }
}

describe('orca bot set-avatar-rig CLI', () => {
  it('validates v1.2 rig directory and rejects missing, corrupted, oversized, or symlinked files', async () => {
    const manifest = JSON.stringify({
      version: 1.2,
      canvas: { width: 512, height: 512 },
      defaultLiveEyes: 'left-only',
      ahogeZOrder: 'front',
      pivots: { headCenter: { x: 256, y: 280 }, ahoge: { x: 256, y: 120 } },
      eyes: { left: { centerX: 160, centerY: 300, maxOffsetX: 6, maxOffsetY: 4 } },
      layers: {
        baseHeadEyesEmpty: 'base.png',
        ahoge: 'hat.png',
        foregroundTop: 'glasses.png'
      }
    })
    const loaded = await loadLocalAvatarRigDirectory(
      'demo-rig',
      '/virtual',
      makeVirtualRigFs({
        'rig.json': manifest,
        'base.png': syntheticPng(),
        'hat.png': syntheticPng(),
        'glasses.png': syntheticPng()
      })
    )
    expect(loaded.manifest.version).toBe(1.2)
    expect(Object.keys(loaded.files).sort()).toEqual(['base.png', 'glasses.png', 'hat.png'])

    await expect(
      loadLocalAvatarRigDirectory(
        'demo-rig',
        '/virtual',
        makeVirtualRigFs({ 'rig.json': manifest, 'base.png': syntheticPng() })
      )
    ).rejects.toThrow('Missing referenced PNG layer')

    await expect(
      loadLocalAvatarRigDirectory(
        'demo-rig',
        '/virtual',
        makeVirtualRigFs({
          'rig.json': manifest,
          'base.png': syntheticPng(4096, 512),
          'hat.png': syntheticPng(),
          'glasses.png': syntheticPng()
        })
      )
    ).rejects.toThrow('exceeds the 2048x2048 px limit')

    await expect(
      loadLocalAvatarRigDirectory(
        'demo-rig',
        '/virtual',
        makeVirtualRigFs(
          {
            'rig.json': manifest,
            'base.png': syntheticPng(),
            'hat.png': syntheticPng(),
            'glasses.png': syntheticPng()
          },
          { symlinks: new Set(['hat.png']) }
        )
      )
    ).rejects.toThrow('symbolic link')

    await expect(
      loadLocalAvatarRigDirectory(
        'demo-rig',
        '/virtual',
        makeVirtualRigFs(
          {
            'rig.json': manifest,
            'base.png': syntheticPng(),
            'hat.png': syntheticPng(),
            'glasses.png': syntheticPng()
          },
          { realpaths: { 'glasses.png': '/outside/secret.png' } }
        )
      )
    ).rejects.toThrow('resolves outside')

    await expect(
      loadLocalAvatarRigDirectory(
        'demo-rig',
        '/virtual',
        makeVirtualRigFs({
          'rig.json': 'x'.repeat(65 * 1024),
          'base.png': syntheticPng()
        })
      )
    ).rejects.toThrow('64 KB size limit')
  })

  it('registers spec and dispatches --clear against bots.avatar.rig.clear', async () => {
    const bot = makeTestBot({ id: 'bot-1', name: 'planner', avatarRevision: 2 })
    const client = new RuntimeClient('/virtual')
    const call = vi.spyOn(client, 'call').mockImplementation(async (method) => {
      if (method === 'bots.list') {
        return {
          id: 'req-1',
          ok: true,
          result: { bots: [bot], threadReplies: true },
          _meta: { runtimeId: 'rt-1' }
        }
      }
      if (method === 'bots.avatar.rig.clear') {
        return {
          id: 'req-2',
          ok: true,
          result: { bot: { ...bot, avatarRevision: 3 }, cleared: true },
          _meta: { runtimeId: 'rt-1' }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    const logs: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.map(String).join(' '))
    })
    try {
      const parsed = parseArgs(
        ['bot', 'set-avatar-rig', '--bot', 'planner', '--clear'],
        [['bot', 'set-avatar-rig']],
        COMMAND_SPECS
      )
      await BOT_AVATAR_RIG_HANDLERS['bot set-avatar-rig']!({
        client,
        cwd: '/virtual',
        json: false,
        flags: parsed.flags
      })
      expect(call).toHaveBeenCalledWith('bots.avatar.rig.clear', { botId: 'bot-1' })
      expect(logs.join('\n')).toContain("Cleared planner's avatar rig")

      const both = parseArgs(
        ['bot', 'set-avatar-rig', '--bot', 'planner', '--dir', './x', '--clear'],
        [['bot', 'set-avatar-rig']],
        COMMAND_SPECS
      )
      await expect(
        BOT_AVATAR_RIG_HANDLERS['bot set-avatar-rig']!({
          client,
          cwd: '/virtual',
          json: false,
          flags: both.flags
        })
      ).rejects.toThrow('not both')
    } finally {
      spy.mockRestore()
    }
  })
})
