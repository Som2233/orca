import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as BotHostsModule from '@/lib/bot-hosts'
import { validateAvatarRigManifest } from '../../../../../shared/bots/bot-avatar-rig-validation'

const mocks = vi.hoisted(() => ({
  callBotRpc: vi.fn()
}))

vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const original = await importOriginal<typeof BotHostsModule>()
  return {
    ...original,
    callBotRpc: mocks.callBotRpc
  }
})

import { clearBotAvatarRigCache, peekBotAvatarRig, readBotAvatarRig } from './bot-avatar-rig-cache'

function makeValidatedManifest() {
  const res = validateAvatarRigManifest({
    version: 1.2,
    canvas: { width: 512, height: 512 },
    pivots: { headCenter: { x: 256, y: 280 } },
    layers: { baseHeadEyesEmpty: 'base.png' }
  })
  if (!res.ok) {
    throw new Error(res.reason)
  }
  return res.manifest
}

function stubGlobalImage(): () => void {
  const originalImage = globalThis.Image
  class FakeImage {
    decoding = 'async'
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_value: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only Image stub for decoding data URLs in Node/Vitest
  globalThis.Image = FakeImage as unknown as typeof Image
  return () => {
    globalThis.Image = originalImage
  }
}

describe('bot-avatar-rig-cache reconnect recovery and revision eviction', () => {
  afterEach(() => {
    clearBotAvatarRigCache()
    mocks.callBotRpc.mockReset()
  })

  it('does not cache null on RPC transport failure and recovers on reconnect generation', async () => {
    const restoreImage = stubGlobalImage()
    try {
      const bot = { hostId: 'local' as const, id: 'bot-reconnect' }
      mocks.callBotRpc.mockRejectedValueOnce(new Error('host_disconnected'))

      expect(await readBotAvatarRig(bot, 1, 1)).toBeNull()
      // Transient error must NOT poison cache with negative null.
      expect(peekBotAvatarRig(bot, 1, 1)).toBeUndefined()

      // Confirmed absence caches null only for the current host generation.
      mocks.callBotRpc.mockResolvedValueOnce({ rig: null })
      expect(await readBotAvatarRig(bot, 1, 1)).toBeNull()
      expect(peekBotAvatarRig(bot, 1, 1)).toBeNull()
      // Generation bump invalidates negative absence so reconnect re-fetches.
      expect(peekBotAvatarRig(bot, 1, 2)).toBeUndefined()

      mocks.callBotRpc.mockResolvedValueOnce({
        rig: { manifest: makeValidatedManifest(), files: { 'base.png': 'AA==' }, revision: 1 }
      })
      const loaded = await readBotAvatarRig(bot, 1, 2)
      expect(loaded?.manifest.version).toBe(1.2)
      expect(peekBotAvatarRig(bot, 1, 2)).toBe(loaded)
    } finally {
      restoreImage()
    }
  })

  it('evicts previous revision decoded cache entry when a new revision loads', async () => {
    const restoreImage = stubGlobalImage()
    try {
      const bot = { hostId: 'local' as const, id: 'bot-evict' }
      const manifest = makeValidatedManifest()
      mocks.callBotRpc
        .mockResolvedValueOnce({ rig: { manifest, files: { 'base.png': 'AA==' }, revision: 1 } })
        .mockResolvedValueOnce({ rig: { manifest, files: { 'base.png': 'AQ==' }, revision: 2 } })

      const rev1 = await readBotAvatarRig(bot, 1, 1)
      expect(peekBotAvatarRig(bot, 1, 1)).toBe(rev1)

      const rev2 = await readBotAvatarRig(bot, 2, 1)
      expect(peekBotAvatarRig(bot, 2, 1)).toBe(rev2)
      // Old revision must be evicted to release decoded bitmaps.
      expect(peekBotAvatarRig(bot, 1, 1)).toBeUndefined()
    } finally {
      restoreImage()
    }
  })
})
