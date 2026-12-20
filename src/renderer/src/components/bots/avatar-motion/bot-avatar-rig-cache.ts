// Shared renderer cache & loader for per-bot Avatar Rig bundles via bots.avatar.rig.read.
import { useEffect, useState } from 'react'
import { useBotHostGeneration } from '@/lib/bot-host-link-read'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import {
  listAvatarRigReferencedFiles,
  type AvatarRigManifest
} from '../../../../../shared/bots/bot-avatar-rig-contract'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import type { LoadedAvatarRig } from './avatar-rig-renderer'

type RigCacheEntry = {
  generation: number
  rig: LoadedAvatarRig | null
}

const rigCache = new BoundedMap<string, RigCacheEntry>({ maxEntries: 32 })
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

async function fetchRig(bot: BotRef, revision: number): Promise<LoadedAvatarRig | null> {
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
    return null
  }
  if (!response?.rig) {
    return null
  }
  const { manifest } = response.rig
  let fileBase64Map = response.rig.files
  if (!fileBase64Map) {
    const filenames = listAvatarRigReferencedFiles(manifest)
    const fetched = await Promise.all(
      filenames.map(async (file) => {
        try {
          const res = await callBotRpc<{ file: string; png: string | null }>(
            bot,
            'bots.avatar.rig.read',
            { botId: bot.id, file }
          )
          return [file, res?.png ?? null] as const
        } catch {
          return [file, null] as const
        }
      })
    )
    fileBase64Map = {}
    for (const [file, png] of fetched) {
      if (!png) {
        return null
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
      return null
    }
    images[file] = img
  }
  return { manifest, images, revision: response.rig.revision ?? revision }
}

function readBotAvatarRig(
  bot: BotRef,
  revision: number,
  generation: number
): Promise<LoadedAvatarRig | null> {
  const key = `${botRefKey(bot)}|${revision}`
  const cached = rigCache.get(key)
  if (cached && (cached.rig !== null || cached.generation === generation)) {
    return Promise.resolve(cached.rig)
  }
  const inFlight = pendingReads.get(key)
  if (inFlight) {
    return inFlight
  }
  const promise = fetchRig(bot, revision)
    .then((rig) => {
      rigCache.set(key, { generation, rig })
      return rig
    })
    .finally(() => {
      if (pendingReads.get(key) === promise) {
        pendingReads.delete(key)
      }
    })
  pendingReads.set(key, promise)
  return promise
}

export function peekBotAvatarRig(
  bot: BotRef,
  revision: number
): LoadedAvatarRig | null | undefined {
  return rigCache.peek(`${botRefKey(bot)}|${revision}`)?.rig
}

export function useBotAvatarRig(bot: BotRef & { avatarRevision?: number }): LoadedAvatarRig | null {
  const revision = bot.avatarRevision ?? 0
  const generation = useBotHostGeneration(bot.hostId)
  const key = `${botRefKey(bot)}|${revision}`
  const [state, setState] = useState<{ key: string; rig: LoadedAvatarRig | null }>(() => ({
    key,
    rig: peekBotAvatarRig(bot, revision) ?? null
  }))

  useEffect(() => {
    let active = true
    const ref: BotRef = { hostId: bot.hostId, id: bot.id }
    const cached = peekBotAvatarRig(ref, revision)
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
