// Atomic cross-process mutex for ~/.orca/memory/_meta/dreamer.lock (SRC-33).
import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { memoryMetaDirectory } from './three-domain-memory-root'

export const DEFAULT_DREAMER_LOCK_STALE_MS = 30 * 60 * 1000

export type DreamerLockInfo = {
  pid: number
  ownerId: string
  startedAt: string
  heartbeat: string
  snapshotHash: string
}

export type DreamerLockHandle = {
  lockPath: string
  info: DreamerLockInfo
  refreshHeartbeat: () => Promise<void>
  release: () => Promise<void>
}

export type AcquireDreamerLockResult =
  | { acquired: true; handle: DreamerLockHandle }
  | { acquired: false; existing: DreamerLockInfo | null; reason: 'locked' }

function parseLockInfo(raw: string): DreamerLockInfo | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) {
      return null
    }
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.ownerId === 'string' &&
      typeof parsed.startedAt === 'string' &&
      typeof parsed.heartbeat === 'string' &&
      typeof parsed.snapshotHash === 'string'
    ) {
      return {
        pid: parsed.pid,
        ownerId: parsed.ownerId,
        startedAt: parsed.startedAt,
        heartbeat: parsed.heartbeat,
        snapshotHash: parsed.snapshotHash
      }
    }
    return null
  } catch {
    return null
  }
}

function isLockStale(info: DreamerLockInfo | null, nowMs: number, staleMs: number): boolean {
  if (!info) {
    return true
  }
  const heartbeatMs = Date.parse(info.heartbeat)
  if (!Number.isFinite(heartbeatMs)) {
    return true
  }
  return nowMs - heartbeatMs > staleMs
}

export function computeDreamerSnapshotHash(seed: string): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, 16)
}

/**
 * Atomically acquires `_meta/dreamer.lock` via `O_CREAT | O_EXCL` (`flag: 'wx'`).
 * Never double-writes when scheduled `02:00` and manual Dreamer runs collide.
 */
export async function acquireDreamerLock(options: {
  memoryRoot: string
  ownerId: string
  snapshotSeed?: string
  now?: () => number
  staleMs?: number
}): Promise<AcquireDreamerLockResult> {
  const nowFn = options.now ?? Date.now
  const staleMs = options.staleMs ?? DEFAULT_DREAMER_LOCK_STALE_MS
  const metaDir = memoryMetaDirectory(options.memoryRoot)
  await fsp.mkdir(metaDir, { recursive: true })
  const lockPath = join(metaDir, 'dreamer.lock')

  const tryCreate = async (): Promise<DreamerLockInfo | null> => {
    const nowIso = new Date(nowFn()).toISOString()
    const info: DreamerLockInfo = {
      pid: process.pid,
      ownerId: options.ownerId,
      startedAt: nowIso,
      heartbeat: nowIso,
      snapshotHash: computeDreamerSnapshotHash(
        options.snapshotSeed ?? `${options.ownerId}:${nowIso}`
      )
    }
    try {
      await fsp.writeFile(lockPath, `${JSON.stringify(info, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx'
      })
      return info
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EEXIST') {
        return null
      }
      throw error
    }
  }

  let acquiredInfo = await tryCreate()
  if (!acquiredInfo) {
    const existingRaw = await fsp.readFile(lockPath, 'utf8').catch(() => null)
    const existing = existingRaw ? parseLockInfo(existingRaw) : null
    if (isLockStale(existing, nowFn(), staleMs)) {
      await fsp.unlink(lockPath).catch(() => {})
      acquiredInfo = await tryCreate()
    }
    if (!acquiredInfo) {
      return { acquired: false, existing, reason: 'locked' }
    }
  }

  const currentInfo = acquiredInfo
  let released = false
  const handle: DreamerLockHandle = {
    lockPath,
    info: currentInfo,
    refreshHeartbeat: async () => {
      if (released) {
        return
      }
      const next: DreamerLockInfo = {
        ...currentInfo,
        heartbeat: new Date(nowFn()).toISOString()
      }
      await fsp.writeFile(lockPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8').catch(() => {})
    },
    release: async () => {
      if (released) {
        return
      }
      released = true
      const raw = await fsp.readFile(lockPath, 'utf8').catch(() => null)
      const parsed = raw ? parseLockInfo(raw) : null
      if (!parsed || parsed.ownerId === currentInfo.ownerId) {
        await fsp.unlink(lockPath).catch(() => {})
      }
    }
  }
  return { acquired: true, handle }
}
