// Shared renderer cache & loader for per-bot Avatar Rig bundles via bots.avatar.rig.read.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  listAvatarRigRenderableFiles,
  type AvatarRigManifest
} from '../../../../../shared/bots/bot-avatar-rig-contract'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import type { LoadedAvatarRig } from './avatar-rig-renderer'

type RigCacheEntry = {
  generation: number
  rig: LoadedAvatarRig | null
}

type FetchRigResult = { status: 'ok'; rig: LoadedAvatarRig | null } | { status: 'error' }

const rigCache = new BoundedMap<string, RigCacheEntry>({ maxEntries: 32 })
const latestKeyByBot = new Map<string, string>()
const pendingReads = new Map<string, Promise<LoadedAvatarRig | null>>()

function decodeBase64Png(base64: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('avatar_rig_image_decode_failed'))
    img.src = `data:image/png;base64,${base64}`
  })
}

async function fetchRig(bot: BotRef, revision: number): Promise<FetchRigResult> {
  let response: {
    rig: {
      manifest: AvatarRigManifest
      files: Record<string, string> | null
      revision: number
    } | null
  }
  try {
    response = await callBotRpc(bot, 'bots.avatar.rig.read', { botId: bot.id })
  } catch {
    return { status: 'error' }
  }
  if (!response?.rig) {
    return { status: 'ok', rig: null }
  }
  const { manifest } = response.rig
  let fileBase64Map = response.rig.files
  if (!fileBase64Map) {
    const filenames = listAvatarRigRenderableFiles(manifest)
    const fetched = await Promise.all(
      filenames.map(async (file) => {
        try {
          const res = await callBotRpc<{ file: string; png: string | null }>(
            bot,
            'bots.avatar.rig.read',
            { botId: bot.id, file }
          )
          return { file, png: res?.png ?? null, failed: false }
        } catch {
          return { file, png: null, failed: true }
        }
      })
    )
    if (fetched.some((entry) => entry.failed)) {
      return { status: 'error' }
    }
    fileBase64Map = {}
    for (const { file, png } of fetched) {
      if (!png) {
        return { status: 'ok', rig: null }
      }
      fileBase64Map[file] = png
    }
  }
  const decodedEntries = await Promise.all(
    Object.entries(fileBase64Map).map(async ([file, b64]) => {
      try {
        return [file, await decodeBase64Png(b64)] as const
      } catch {
        return [file, null] as const
      }
    })
  )
  const images: Record<string, HTMLImageElement> = {}
  for (const [file, img] of decodedEntries) {
    if (!img) {
      return { status: 'error' }
    }
    images[file] = img
  }
  return { status: 'ok', rig: { manifest, images, revision: response.rig.revision ?? revision } }
}

function storeRigCacheEntry(botKey: string, cacheKey: string, entry: RigCacheEntry): void {
  const previousKey = latestKeyByBot.get(botKey)
  if (previousKey && previousKey !== cacheKey) {
    rigCache.delete(previousKey)
  }
  latestKeyByBot.set(botKey, cacheKey)
  rigCache.set(cacheKey, entry)
}

export function readBotAvatarRig(
  bot: BotRef,
  revision: number,
  generation: number
): Promise<LoadedAvatarRig | null> {
  const botKey = botRefKey(bot)
  const cacheKey = `${botKey}|${revision}`
  const cached = rigCache.get(cacheKey)
  if (cached && (cached.rig !== null || cached.generation === generation)) {
    return Promise.resolve(cached.rig)
  }
  const pendingKey = `${cacheKey}|${generation}`
  const inFlight = pendingReads.get(pendingKey)
  if (inFlight) {
    return inFlight
  }
  const promise = fetchRig(bot, revision)
    .then((result) => {
      // Never poison cache with negative null on transient RPC/network errors so reconnects recover.
      if (result.status === 'ok') {
        storeRigCacheEntry(botKey, cacheKey, { generation, rig: result.rig })
        return result.rig
      }
      return null
    })
    .finally(() => {
      if (pendingReads.get(pendingKey) === promise) {
        pendingReads.delete(pendingKey)
      }
    })
  pendingReads.set(pendingKey, promise)
  return promise
}

export function peekBotAvatarRig(
  bot: BotRef,
  revision: number,
  generation: number
): LoadedAvatarRig | null | undefined {
  const cached = rigCache.peek(`${botRefKey(bot)}|${revision}`)
  if (!cached) {
    return undefined
  }
  if (cached.rig !== null) {
    return cached.rig
  }
  return cached.generation === generation ? null : undefined
}

export function clearBotAvatarRigCache(): void {
  rigCache.clear()
  latestKeyByBot.clear()
  pendingReads.clear()
}

const subscribeToBotHostCameBack = (listener: () => void): (() => void) =>
  onBotHostCameBack(() => listener())

function useBotHostGeneration(hostId: ExecutionHostId): number {
  const read = (): number => botHostGeneration(hostId)
  return useSyncExternalStore(subscribeToBotHostCameBack, read, read)
}

export function useBotAvatarRig(bot: BotRef & { avatarRevision?: number }): LoadedAvatarRig | null {
  const revision = bot.avatarRevision ?? 0
  const generation = useBotHostGeneration(bot.hostId)
  const key = `${botRefKey(bot)}|${revision}|${generation}`
  const [state, setState] = useState<{ key: string; rig: LoadedAvatarRig | null }>(() => ({
    key,
    rig: peekBotAvatarRig(bot, revision, generation) ?? null
  }))

  useEffect(() => {
    let active = true
    const ref: BotRef = { hostId: bot.hostId, id: bot.id }
    const cached = peekBotAvatarRig(ref, revision, generation)
    if (cached !== undefined) {
      setState((prev) => (prev.key === key && prev.rig === cached ? prev : { key, rig: cached }))
      return
    }
    void readBotAvatarRig(ref, revision, generation).then((rig) => {
      if (active) {
        setState({ key, rig })
      }
    })
    return () => {
      active = false
    }
  }, [bot.hostId, bot.id, key, revision, generation])

  return state.key === key ? state.rig : null
}
