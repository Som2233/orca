import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_AVATAR_RIG_DIR,
  BOT_AVATAR_RIG_MANIFEST,
  BOT_AVATAR_RIG_MAX_FILES,
  BOT_AVATAR_RIG_MAX_TOTAL_BYTES,
  isSafeRigPngFilename,
  type AvatarRigManifest
} from '../../../shared/bots/bot-avatar-rig-contract'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { BotAvatarUploadGate, botForManualPicture, readBotHomePicture } from './bot-avatar-revision'
import {
  decodeAndValidateAvatarRigPayload,
  readAvatarRigSnapshotFromDisk,
  writeAvatarRigAtomically,
  type DiskAvatarRigSnapshot
} from './bot-avatar-rig-codec'
import { type BotHomeFilesystem, botHomeFolder, writeBotHome } from '../bot-home'
import { type BotStore, requireBotStore, requireStoredBot } from '../bot-controller-store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

type RigStoreHost = {
  getFolderWorkspaces: () => readonly FolderWorkspace[]
  saveBot: (bot: Bot) => void
}
type AvatarRigDeps<S extends RigStoreHost> = {
  filesystem: BotHomeFilesystem
  botsRoot: () => string
  requireStore: () => S
  requireBot: (store: S, botId: string) => Bot
  notifyBotsWritten: (catalogChanged: boolean) => void
}
export type BotAvatarRigReadResult = {
  manifest: AvatarRigManifest
  files: Record<string, string> | null
  revision: number
} | null
export type BotAvatarRigFileReadResult = { file: string; png: string | null; revision: number }

export function createBotAvatarStores<S extends RigStoreHost>(
  deps: Pick<AvatarRigDeps<S>, 'filesystem' | 'botsRoot' | 'notifyBotsWritten'>,
  requireStore: () => S,
  requireBot: (store: S, botId: string) => Bot,
  serialize: <T>(work: () => Promise<T>) => Promise<T>
): { avatarUploads: BotAvatarUploadGate<S>; avatarRigs: BotAvatarRigStore<S> } {
  const full = { ...deps, requireStore, requireBot }
  const avatarRigs = new BotAvatarRigStore(full, serialize)
  const avatarUploads = new BotAvatarUploadGate(
    { ...full, onAvatarImageReplaced: (bot) => avatarRigs.removeForAvatarChange(bot) },
    serialize
  )
  return { avatarUploads, avatarRigs }
}

export function botAvatarStoresOf(
  deps: Pick<AvatarRigDeps<BotStore>, 'filesystem' | 'botsRoot' | 'notifyBotsWritten'> & {
    getStore: () => RuntimeStore | null
  },
  serialize: <T>(work: () => Promise<T>) => Promise<T>
): { avatarUploads: BotAvatarUploadGate<BotStore>; avatarRigs: BotAvatarRigStore<BotStore> } {
  return createBotAvatarStores(
    deps,
    () => requireBotStore(deps.getStore()),
    requireStoredBot,
    serialize
  )
}

type StagedUpload = {
  botId: string
  createdAt: number
  files: Map<string, { chunkCount: number; chunks: Map<number, string> }>
  approxBytes: number
}

const STAGE_TTL_MS = 5 * 60 * 1000
const MAX_ACTIVE_STAGES = 8

export class BotAvatarRigStore<S extends RigStoreHost> {
  private readonly cache = new Map<string, DiskAvatarRigSnapshot>()
  private readonly stages = new Map<string, StagedUpload>()
  private readonly writing = new Map<string, Promise<void>>()
  private readonly seq = new Map<string, number>()

  constructor(
    private readonly deps: AvatarRigDeps<S>,
    private readonly serialize: <T>(work: () => Promise<T>) => Promise<T>
  ) {}

  async read(botId: string): Promise<BotAvatarRigReadResult> {
    const entry = await this.loadCached(botId)
    return entry.manifest
      ? { manifest: entry.manifest, files: entry.inlineBase64, revision: entry.revision }
      : null
  }

  async readFile(botId: string, file: string): Promise<BotAvatarRigFileReadResult> {
    if (!isSafeRigPngFilename(file)) {
      throw new Error('bot_avatar_rig_file_invalid')
    }
    const entry = await this.loadCached(botId)
    const bytes = entry.files.get(file)
    return { file, png: bytes ? bytes.toString('base64') : null, revision: entry.revision }
  }

  stageChunk(
    botId: string,
    stageId: string,
    file: string,
    chunkBase64: string,
    chunkIndex: number,
    chunkCount: number
  ): { staged: true } {
    this.deps.requireBot(this.deps.requireStore(), botId)
    if (!isSafeRigPngFilename(file) || chunkIndex >= chunkCount) {
      throw new Error('bot_avatar_rig_stage_invalid')
    }
    const cutoff = Date.now() - STAGE_TTL_MS
    for (const [k, s] of this.stages.entries()) {
      if (s.createdAt < cutoff) {
        this.stages.delete(k)
      }
    }
    const key = `${botId}|${stageId}`
    let stage = this.stages.get(key)
    if (!stage) {
      const oldest = this.stages.size >= MAX_ACTIVE_STAGES ? this.stages.keys().next().value : null
      if (oldest) {
        this.stages.delete(oldest)
      }
      stage = { botId, createdAt: Date.now(), files: new Map(), approxBytes: 0 }
      this.stages.set(key, stage)
    }
    if (!stage.files.has(file) && stage.files.size >= BOT_AVATAR_RIG_MAX_FILES) {
      throw new Error('bot_avatar_rig_too_many_files')
    }
    const bucket = stage.files.get(file) ?? { chunkCount, chunks: new Map<number, string>() }
    if (bucket.chunkCount !== chunkCount) {
      throw new Error('bot_avatar_rig_stage_invalid')
    }
    const prevLen = bucket.chunks.get(chunkIndex)?.length ?? 0
    const addedBytes = Math.ceil(((chunkBase64.length - prevLen) * 3) / 4)
    if (stage.approxBytes + addedBytes > BOT_AVATAR_RIG_MAX_TOTAL_BYTES) {
      throw new Error('bot_avatar_rig_too_large')
    }
    bucket.chunks.set(chunkIndex, chunkBase64)
    stage.files.set(file, bucket)
    stage.approxBytes += Math.max(0, addedBytes)
    return { staged: true }
  }

  commitStaged(
    botId: string,
    stageId: string,
    manifestJson: string
  ): Promise<{ bot: Bot; fileCount: number }> {
    const key = `${botId}|${stageId}`
    const stage = this.stages.get(key)
    if (!stage) {
      return Promise.reject(new Error('bot_avatar_rig_stage_missing'))
    }
    const assembled: Record<string, string> = {}
    for (const [file, bucket] of stage.files.entries()) {
      const parts: string[] = []
      for (let i = 0; i < bucket.chunkCount; i += 1) {
        const part = bucket.chunks.get(i)
        if (part === undefined) {
          return Promise.reject(new Error(`bot_avatar_rig_stage_incomplete:${file}`))
        }
        parts.push(part)
      }
      assembled[file] = parts.join('')
    }
    this.stages.delete(key)
    return this.setDirect(botId, manifestJson, assembled)
  }

  setDirect(
    botId: string,
    manifestJson: string,
    filesBase64: Record<string, string>
  ): Promise<{ bot: Bot; fileCount: number }> {
    let prepared: { manifest: AvatarRigManifest; decoded: Map<string, Buffer> }
    try {
      prepared = decodeAndValidateAvatarRigPayload(manifestJson, filesBase64)
    } catch (error) {
      return Promise.reject(error)
    }
    return this.runLockedWrite(botId, async () => {
      const { store, current, folder } = await this.prepareWrite(botId)
      await writeAvatarRigAtomically(
        this.deps.filesystem,
        folder,
        prepared.manifest,
        prepared.decoded
      )
      const next = await this.commitRevision(store, current, folder, botId)
      return { bot: next, fileCount: prepared.decoded.size }
    })
  }

  clear(botId: string): Promise<{ bot: Bot; cleared: boolean }> {
    return this.runLockedWrite(botId, async () => {
      const { store, current, folder, rigDir } = await this.prepareWrite(botId)
      const existed =
        (await this.deps.filesystem.readText(join(rigDir, BOT_AVATAR_RIG_MANIFEST))) !== null
      await this.deps.filesystem.removeTree(rigDir)
      const next = await this.commitRevision(store, current, folder, botId)
      return { bot: next, cleared: existed }
    })
  }

  /** Removes a stale rig directory when the user replaces the bot's avatar with a static picture or mascot. */
  async removeForAvatarChange(bot: Bot): Promise<void> {
    this.bumpSeq(bot.id)
    const rigDir = join(botHomeFolder(bot, this.deps.botsRoot()), BOT_AVATAR_RIG_DIR)
    await this.deps.filesystem.removeTree(rigDir)
    this.forget(bot.id)
    this.bumpSeq(bot.id)
  }

  forget(botId: string): void {
    this.cache.delete(botId)
    this.seq.delete(botId)
    for (const [key, stage] of this.stages.entries()) {
      if (stage.botId === botId) {
        this.stages.delete(key)
      }
    }
  }

  private runLockedWrite<T>(botId: string, work: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      this.writing.set(botId, gate)
      this.bumpSeq(botId)
      try {
        return await work()
      } finally {
        this.cache.delete(botId)
        this.bumpSeq(botId)
        if (this.writing.get(botId) === gate) {
          this.writing.delete(botId)
        }
        release()
      }
    })
  }

  private bumpSeq(botId: string): void {
    this.seq.set(botId, (this.seq.get(botId) ?? 0) + 1)
  }

  private async prepareWrite(botId: string) {
    const store = this.deps.requireStore()
    const bot = this.deps.requireBot(store, botId)
    const folder = botHomeFolder(bot, this.deps.botsRoot())
    const home = await readBotHomePicture(this.deps, bot)
    const current = await botForManualPicture(this.deps, home, () => store.getFolderWorkspaces())
    return { store, current, folder, rigDir: join(folder, BOT_AVATAR_RIG_DIR) }
  }

  private async commitRevision(
    store: S,
    current: Bot,
    folder: string,
    botId: string
  ): Promise<Bot> {
    const next: Bot = {
      ...current,
      avatarRevision: (current.avatarRevision ?? 0) + 1,
      updatedAt: Date.now()
    }
    await writeBotHome(this.deps.filesystem, folder, next)
    store.saveBot(next)
    this.cache.delete(botId)
    this.deps.notifyBotsWritten(false)
    return next
  }

  private async loadCached(botId: string): Promise<DiskAvatarRigSnapshot> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const barrier = this.writing.get(botId)
      if (barrier) {
        await barrier
      }
      const seqBefore = this.seq.get(botId) ?? 0
      const bot = this.deps.requireBot(this.deps.requireStore(), botId)
      const revision = bot.avatarRevision ?? 0
      const cached = this.cache.get(botId)
      if (cached && cached.revision === revision) {
        return cached
      }
      const loaded = await readAvatarRigSnapshotFromDisk(
        this.deps.filesystem,
        botHomeFolder(bot, this.deps.botsRoot()),
        revision
      )
      if ((this.seq.get(botId) ?? 0) === seqBefore && !this.writing.has(botId)) {
        this.cache.set(botId, loaded)
        return loaded
      }
    }
    return this.serialize(async () => {
      const bot = this.deps.requireBot(this.deps.requireStore(), botId)
      const loaded = await readAvatarRigSnapshotFromDisk(
        this.deps.filesystem,
        botHomeFolder(bot, this.deps.botsRoot()),
        bot.avatarRevision ?? 0
      )
      this.cache.set(botId, loaded)
      return loaded
    })
  }
}
