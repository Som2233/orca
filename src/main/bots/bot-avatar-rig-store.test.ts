import { join, normalize } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BotAvatarRigStore } from './bot-avatar-rig-store'
import type { BotHomeFilesystem } from './bot-home'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'

/** Minimal valid PNG header with width/height IHDR chunk for synthetic test assets. */
function syntheticPng(width = 64, height = 64, tag = 1): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  buf[32] = tag & 0xff
  return buf
}

function createMemoryBotFs(): BotHomeFilesystem {
  const files = new Map<string, Buffer>()
  const key = (p: string) => normalize(p)
  return {
    readText: async (p) => {
      const b = files.get(key(p))
      return b ? b.toString('utf8') : null
    },
    readBytes: async (p) => files.get(key(p)) ?? null,
    listNames: async () => [],
    statFile: async (p) => {
      const b = files.get(key(p))
      return b ? { size: b.byteLength, mtimeMs: 1 } : null
    },
    fileMissing: async (p) => !files.has(key(p)),
    writeBytes: async (p, bytes) => {
      files.set(key(p), Buffer.from(bytes))
    },
    replaceBytes: async (p, bytes) => {
      files.set(key(p), Buffer.from(bytes))
    },
    writeText: async (p, text, options) => {
      const k = key(p)
      if (options?.exclusive && files.has(k)) {
        return false
      }
      files.set(k, Buffer.from(text, 'utf8'))
      return true
    },
    replaceText: async (p, expected, text) => {
      const k = key(p)
      if (files.get(k)?.toString('utf8') !== expected) {
        return false
      }
      files.set(k, Buffer.from(text, 'utf8'))
      return true
    },
    reserveDirectory: async () => true,
    makeDirectory: async () => undefined,
    removeTree: async (dir) => {
      const prefix = `${key(dir)}`
      for (const k of files.keys()) {
        if (k === prefix || k.startsWith(`${prefix}/`) || k.startsWith(`${prefix}\\`)) {
          files.delete(k)
        }
      }
    }
  }
}

describe('BotAvatarRigStore', () => {
  it('installs v1.2 rig via chunked stage+commit, caches reads by revision, rejects traversal, and clears cleanly', async () => {
    const fs = createMemoryBotFs()
    const botsRoot = '/virtual/bots'
    let storedBot: Bot = makeTestBot({
      id: 'bot-rig-1',
      folder: 'synthetic-bot',
      folderWorkspaceId: 'fw-rig-1',
      avatarRevision: 0
    })
    const homeDir = join(botsRoot, storedBot.folder)
    const notifyBotsWritten = vi.fn()
    const folderWorkspace: FolderWorkspace = {
      id: storedBot.folderWorkspaceId,
      projectGroupId: 'pg-bots',
      folderPath: homeDir,
      name: storedBot.name,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      sortOrder: 0,
      isPinned: false,
      lastActivityAt: 0,
      createdAt: 0,
      updatedAt: 0
    }
    const store = {
      getFolderWorkspaces: () => [folderWorkspace],
      saveBot: (next: Bot) => {
        storedBot = next
      }
    }

    const rigStore = new BotAvatarRigStore(
      {
        filesystem: fs,
        botsRoot: () => botsRoot,
        requireStore: () => store,
        requireBot: (_s, id) => {
          if (id !== storedBot.id) {
            throw new Error('bot_not_found')
          }
          return storedBot
        },
        notifyBotsWritten
      },
      (work) => work()
    )

    // Missing rig returns null silently without errors.
    expect(await rigStore.read(storedBot.id)).toBeNull()

    const manifest = {
      version: 1.2,
      character: 'synthetic-demo',
      canvas: { width: 512, height: 512 },
      defaultLiveEyes: 'left-only',
      ahogeZOrder: 'front',
      pivots: { headCenter: { x: 256, y: 280 }, ahoge: { x: 256, y: 120 } },
      eyes: { left: { centerX: 160, centerY: 300, maxOffsetX: 6, maxOffsetY: 4 } },
      layers: {
        baseHeadEyesEmpty: 'base.png',
        ahoge: 'top_hat.png',
        eyeMaskLeft: 'mask_left.png',
        irisLeft: 'iris_left.png',
        foregroundTop: 'glasses.png'
      },
      expressions: {
        blink: { file: 'expr_blink.png', keepsLiveEyes: false }
      },
      effects: {
        workingStyle: 'scan-ring',
        doneParticleStyle: 'ring'
      }
    }
    const fileNames = [
      'base.png',
      'top_hat.png',
      'mask_left.png',
      'iris_left.png',
      'glasses.png',
      'expr_blink.png'
    ]
    const encodedFiles: Record<string, string> = {}
    for (const file of fileNames) {
      encodedFiles[file] = syntheticPng(64, 64, file.length).toString('base64')
    }

    const stageId = 'stage_test_12345'
    for (const [file, b64] of Object.entries(encodedFiles)) {
      const mid = Math.max(1, Math.floor(b64.length / 2))
      rigStore.stageChunk(storedBot.id, stageId, file, b64.slice(0, mid), 0, 2)
      rigStore.stageChunk(storedBot.id, stageId, file, b64.slice(mid), 1, 2)
    }

    const installed = await rigStore.commitStaged(storedBot.id, stageId, JSON.stringify(manifest))
    expect(installed.fileCount).toBe(6)
    expect(installed.bot.avatarRevision).toBe(1)
    expect(notifyBotsWritten).toHaveBeenCalledTimes(1)

    const readBack = await rigStore.read(storedBot.id)
    expect(readBack).not.toBeNull()
    expect(readBack?.revision).toBe(1)
    expect(readBack?.manifest.version).toBe(1.2)
    expect(readBack?.manifest.effects.workingStyle).toBe('scan-ring')
    expect(Object.keys(readBack?.files ?? {}).sort()).toEqual([...fileNames].sort())

    const single = await rigStore.readFile(storedBot.id, 'glasses.png')
    expect(single.png).toBe(encodedFiles['glasses.png'])
    await expect(rigStore.readFile(storedBot.id, '../bot.json')).rejects.toThrow(
      'bot_avatar_rig_file_invalid'
    )

    const cleared = await rigStore.clear(storedBot.id)
    expect(cleared.cleared).toBe(true)
    expect(cleared.bot.avatarRevision).toBe(2)
    expect(await rigStore.read(storedBot.id)).toBeNull()
  })

  it('rejects non-PNG layer bytes or unexpected extra files on direct set', async () => {
    const fs = createMemoryBotFs()
    let storedBot: Bot = makeTestBot({ id: 'bot-rig-2', folder: 'synthetic-bot-2' })
    const rigStore = new BotAvatarRigStore(
      {
        filesystem: fs,
        botsRoot: () => '/virtual/bots',
        requireStore: () => ({
          getFolderWorkspaces: () => [],
          saveBot: (next: Bot) => {
            storedBot = next
          }
        }),
        requireBot: () => storedBot,
        notifyBotsWritten: vi.fn()
      },
      (work) => work()
    )
    const manifestJson = JSON.stringify({
      version: 1.2,
      canvas: { width: 512, height: 512 },
      pivots: { headCenter: { x: 256, y: 256 } },
      layers: { baseHeadEyesEmpty: 'base.png' }
    })
    await expect(
      rigStore.setDirect(storedBot.id, manifestJson, {
        'base.png': Buffer.from('not-a-png').toString('base64')
      })
    ).rejects.toThrow('bot_avatar_rig_png_invalid')

    await expect(
      rigStore.setDirect(storedBot.id, manifestJson, {
        'base.png': syntheticPng().toString('base64'),
        'extra.png': syntheticPng().toString('base64')
      })
    ).rejects.toThrow('bot_avatar_rig_unexpected_file')
  })
})
