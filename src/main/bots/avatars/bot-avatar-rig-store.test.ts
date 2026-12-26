import { join, normalize } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BotAvatarRigStore } from './bot-avatar-rig-store'
import { BotController } from '../bot-controller'
import type { BotHomeFilesystem } from '../bot-home'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import type { Bot } from '../../../shared/bot-types'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { mascotAvatar } from '../../../shared/bot-avatar'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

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

function createMemoryBotFs(options?: {
  symlinks?: Set<string>
  failRenameTo?: string
}): BotHomeFilesystem {
  const files = new Map<string, Buffer>()
  const dirs = new Set<string>()
  const key = (p: string) => normalize(p)
  const isChildOf = (entry: string, dir: string) =>
    entry === dir || entry.startsWith(`${dir}/`) || entry.startsWith(`${dir}\\`)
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
    fileMissing: async (p) => !files.has(key(p)) && !dirs.has(key(p)),
    writeBytes: async (p, bytes) => {
      files.set(key(p), Buffer.from(bytes))
    },
    replaceBytes: async (p, bytes) => {
      files.set(key(p), Buffer.from(bytes))
    },
    writeText: async (p, text, writeOpts) => {
      const k = key(p)
      if (writeOpts?.exclusive && files.has(k)) {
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
    reserveDirectory: async (dir) => {
      dirs.add(key(dir))
      return true
    },
    makeDirectory: async (dir) => {
      dirs.add(key(dir))
    },
    removeTree: async (dir) => {
      const prefix = key(dir)
      for (const k of files.keys()) {
        if (isChildOf(k, prefix)) {
          files.delete(k)
        }
      }
      for (const d of dirs) {
        if (isChildOf(d, prefix)) {
          dirs.delete(d)
        }
      }
    },
    renamePath: async (from, to) => {
      const src = key(from)
      const dst = key(to)
      if (options?.failRenameTo && dst === key(options.failRenameTo) && src.includes('.tmp-')) {
        throw new Error('simulated_rename_failure')
      }
      for (const [k, v] of Array.from(files.entries())) {
        if (isChildOf(k, src)) {
          files.delete(k)
          files.set(key(dst + k.slice(src.length)), v)
        }
      }
      for (const d of Array.from(dirs)) {
        if (isChildOf(d, src)) {
          dirs.delete(d)
          dirs.add(key(dst + d.slice(src.length)))
        }
      }
    },
    lstatEntry: async (p) => {
      const k = key(p)
      if (options?.symlinks?.has(k)) {
        return { isSymbolicLink: true, isFile: false, isDirectory: false, size: 0 }
      }
      const b = files.get(k)
      if (b) {
        return { isSymbolicLink: false, isFile: true, isDirectory: false, size: b.byteLength }
      }
      if (dirs.has(k)) {
        return { isSymbolicLink: false, isFile: false, isDirectory: true, size: 0 }
      }
      return null
    },
    realpath: async (p) => key(p)
  }
}

describe('BotAvatarRigStore', () => {
  it('installs atomically via stage+commit, skips archive-only layers on read, rejects traversal, and clears on avatar change', async () => {
    const fs = createMemoryBotFs()
    const botsRoot = '/virtual/bots'
    let storedBot: Bot = makeTestBot({
      id: 'bot-rig-1',
      folder: 'synthetic-bot',
      folderWorkspaceId: 'fw-rig-1',
      avatarRevision: 0
    })
    const homeDir = join(botsRoot, storedBot.folder)
    await fs.makeDirectory(homeDir)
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

    expect(await rigStore.read(storedBot.id)).toBeNull()
    expect(() =>
      rigStore.stageChunk('unknown-bot', 'stage_bad_1234', 'base.png', 'AA==', 0, 1)
    ).toThrow('bot_not_found')

    const manifest = {
      version: 1.2,
      character: 'synthetic-demo',
      canvas: { width: 512, height: 512 },
      defaultLiveEyes: 'left-only',
      ahogeZOrder: 'front',
      pivots: { headCenter: { x: 256, y: 280 }, ahoge: { x: 256, y: 120 } },
      eyes: { left: { centerX: 160, centerY: 300, maxOffsetX: 6, maxOffsetY: 4 } },
      layers: {
        cutoutOriginal: 'cutout_original.png',
        baseHeadNoEars: 'base_head_no_ears.png',
        baseHeadEyesEmpty: 'base.png',
        ahoge: 'top_hat.png',
        eyeMaskLeft: 'mask_left.png',
        irisLeft: 'iris_left.png',
        foregroundTop: 'glasses.png'
      },
      expressions: {
        blink: { file: 'expr_blink.png', keepsLiveEyes: false }
      },
      effects: { workingStyle: 'scan-ring', doneParticleStyle: 'ring' }
    }
    const allFiles = [
      'cutout_original.png',
      'base_head_no_ears.png',
      'base.png',
      'top_hat.png',
      'mask_left.png',
      'iris_left.png',
      'glasses.png',
      'expr_blink.png'
    ]
    const encodedFiles: Record<string, string> = {}
    for (const file of allFiles) {
      encodedFiles[file] = syntheticPng(64, 64, file.length).toString('base64')
    }

    const stageId = 'stage_test_12345'
    for (const [file, b64] of Object.entries(encodedFiles)) {
      const mid = Math.max(1, Math.floor(b64.length / 2))
      rigStore.stageChunk(storedBot.id, stageId, file, b64.slice(0, mid), 0, 2)
      rigStore.stageChunk(storedBot.id, stageId, file, b64.slice(mid), 1, 2)
    }

    const installed = await rigStore.commitStaged(storedBot.id, stageId, JSON.stringify(manifest))
    expect(installed.fileCount).toBe(8)
    expect(installed.bot.avatarRevision).toBe(1)

    const readBack = await rigStore.read(storedBot.id)
    expect(readBack?.revision).toBe(1)
    expect(readBack?.manifest.version).toBe(1.2)
    // Render read omits archive-only cutoutOriginal & baseHeadNoEars.
    expect(Object.keys(readBack?.files ?? {}).sort()).toEqual([
      'base.png',
      'expr_blink.png',
      'glasses.png',
      'iris_left.png',
      'mask_left.png',
      'top_hat.png'
    ])

    await expect(rigStore.readFile(storedBot.id, '../bot.json')).rejects.toThrow(
      'bot_avatar_rig_file_invalid'
    )

    // Replacing avatar removes stale rig immediately without leaving orphan files.
    await rigStore.removeForAvatarChange(storedBot)
    expect(await rigStore.read(storedBot.id)).toBeNull()
  })

  it('rejects oversized PNG dimensions (>2048px), symlinks on disk, and rolls back failed atomic swap', async () => {
    const botsRoot = '/virtual/bots'
    let storedBot: Bot = makeTestBot({
      id: 'bot-rig-2',
      folder: 'synthetic-bot-2',
      folderWorkspaceId: 'fw-2'
    })
    const homeDir = join(botsRoot, storedBot.folder)
    const rigDir = join(homeDir, 'avatar-rig')
    const symlinks = new Set<string>()
    let failSwap = false
    const fs = createMemoryBotFs({
      symlinks,
      get failRenameTo() {
        return failSwap ? rigDir : undefined
      }
    })
    await fs.makeDirectory(homeDir)
    const folderWorkspace: FolderWorkspace = {
      id: 'fw-2',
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
    const rigStore = new BotAvatarRigStore(
      {
        filesystem: fs,
        botsRoot: () => botsRoot,
        requireStore: () => ({
          getFolderWorkspaces: () => [folderWorkspace],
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

    // Oversized IHDR decompression bomb rejected.
    await expect(
      rigStore.setDirect(storedBot.id, manifestJson, {
        'base.png': syntheticPng(4096, 4096).toString('base64')
      })
    ).rejects.toThrow('bot_avatar_rig_png_invalid')

    // Install valid v1 rig, then fail next swap and confirm rollback preserved original rig.
    await rigStore.setDirect(storedBot.id, manifestJson, {
      'base.png': syntheticPng(64, 64, 1).toString('base64')
    })
    failSwap = true
    await expect(
      rigStore.setDirect(storedBot.id, manifestJson, {
        'base.png': syntheticPng(64, 64, 2).toString('base64')
      })
    ).rejects.toThrow('simulated_rename_failure')
    failSwap = false
    const preserved = await rigStore.read(storedBot.id)
    expect(preserved?.files?.['base.png']).toBe(syntheticPng(64, 64, 1).toString('base64'))

    // Symlinked layer is rejected on read.
    symlinks.add(normalize(join(rigDir, 'base.png')))
    rigStore.forget(storedBot.id)
    expect(await rigStore.read(storedBot.id)).toBeNull()
  })

  it('clears stale avatar-rig when BotController replaces avatar via setAvatarImage or update({ avatar })', async () => {
    const fs = createMemoryBotFs()
    const botsRoot = '/virtual/bots'
    let storedBot: Bot = makeTestBot({
      id: 'bot-ctrl-1',
      folder: 'ctrl-bot',
      folderWorkspaceId: 'fw-ctrl-1',
      avatar: mascotAvatar('A1'),
      avatarRevision: 0
    })
    const homeDir = join(botsRoot, storedBot.folder)
    await fs.makeDirectory(homeDir)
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore stub exposing only methods BotController reads in this test
    const runtimeStore = {
      getBots: () => [storedBot],
      getFolderWorkspaces: () => [folderWorkspace],
      saveBot: (next: Bot) => {
        storedBot = next
      },
      removeBot: () => undefined,
      getProjectGroups: () => [],
      createProjectGroup: () => undefined,
      updateFolderWorkspace: () => undefined,
      getSettings: () => ({ botsEnabled: true })
    } as unknown as RuntimeStore

    const controller = new BotController({
      getStore: () => runtimeStore,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: async () => folderWorkspace,
      deleteFolderWorkspace: async () => undefined,
      deleteBotAutomations: async () => undefined,
      botsRoot: () => botsRoot,
      slackIconsRoot: () => '/virtual/slack-icons',
      filesystem: fs
    })

    const manifestJson = JSON.stringify({
      version: 1.2,
      canvas: { width: 512, height: 512 },
      pivots: { headCenter: { x: 256, y: 256 } },
      layers: { baseHeadEyesEmpty: 'base.png' }
    })
    await controller.avatarRigs.setDirect(storedBot.id, manifestJson, {
      'base.png': syntheticPng(64, 64, 1).toString('base64')
    })
    expect(await controller.avatarRigs.read(storedBot.id)).not.toBeNull()

    // Uploading a static 512x512 avatar image automatically removes the old rig.
    await controller.setAvatarImage(storedBot.id, syntheticPng(512, 512, 2))
    expect(await controller.avatarRigs.read(storedBot.id)).toBeNull()

    // Re-install rig, then switch avatar to a mascot via update({ avatar }) -> rig removed again.
    await controller.avatarRigs.setDirect(storedBot.id, manifestJson, {
      'base.png': syntheticPng(64, 64, 3).toString('base64')
    })
    expect(await controller.avatarRigs.read(storedBot.id)).not.toBeNull()

    await controller.update(storedBot.id, { avatar: mascotAvatar('B1') })
    expect(await controller.avatarRigs.read(storedBot.id)).toBeNull()
  })
})
