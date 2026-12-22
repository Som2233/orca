// Contained-open async file I/O (O_NONBLOCK | O_NOFOLLOW + realpath + inode identity)
// and racy-stat-safe bounded text cache with Windows concurrent-write lock tolerance.

import { createHash } from 'node:crypto'
import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { isInsideRealDir, resolveRealBrainDir } from './antigravity-swarm-paths'

export const NONBLOCK_READ_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)
const CONTAINED_OPEN_FLAGS = NONBLOCK_READ_FLAGS | (fsConstants.O_NOFOLLOW ?? 0)
const RACY_STAT_WINDOW_MS = 2_000

export type ContainedOpenResult =
  | { ok: true; handle: FileHandle; realPath: string; stat: Stats }
  | { ok: false; error: 'not_found' | 'forbidden' | 'transient' | 'error' }

export type BoundedHandleRead =
  | { kind: 'missing' | 'too_large' | 'transient' | 'error' }
  | { kind: 'ok'; buffer: Buffer; mtimeMs: number; size: number; ino: number; dev: number }

export type CachedTextReadResult =
  | { kind: 'missing' | 'too_large' | 'transient' | 'error' }
  | {
      kind: 'ok'
      text: string
      mtimeMs: number
      size: number
      ino: number
      contentHash: string
    }

function errorCodeOf(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : ''
}

const isEnoentCode = (code: string): boolean => code === 'ENOENT' || code === 'ENOTDIR'
const isAlwaysTransientCode = (code: string): boolean => code === 'EBUSY' || code === 'EAGAIN'
// After realpath containment under brainDir is proven, Windows sharing violations surface as EBUSY/EPERM/EACCES.
const isContainedTransientCode = (code: string): boolean =>
  isAlwaysTransientCode(code) || code === 'EPERM' || code === 'EACCES'
const sameFileIdentity = (a: Stats, b: Stats): boolean => a.dev === b.dev && a.ino === b.ino
const sha256Short = (buf: Buffer): string =>
  createHash('sha256').update(buf).digest('hex').slice(0, 16)

/** Reads up to `maxBytes` from an already-opened handle, checking regular-file and size caps. */
export async function readBoundedFromHandle(
  handle: FileHandle,
  st: Stats,
  maxBytes: number
): Promise<BoundedHandleRead> {
  if (!st.isFile()) {
    return { kind: 'missing' }
  }
  if (st.size > maxBytes) {
    return { kind: 'too_large' }
  }
  try {
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset)
      if (bytesRead <= 0) {
        break
      }
      offset += bytesRead
    }
    if (offset > maxBytes) {
      return { kind: 'too_large' }
    }
    return {
      kind: 'ok',
      buffer: buf.subarray(0, offset),
      mtimeMs: st.mtimeMs,
      size: offset,
      ino: st.ino,
      dev: st.dev
    }
  } catch (error) {
    const code = errorCodeOf(error)
    if (isEnoentCode(code)) {
      return { kind: 'missing' }
    }
    return { kind: isContainedTransientCode(code) ? 'transient' : 'error' }
  }
}

/**
 * Opens `targetPath` under `realpath(brainDir)` with `O_NONBLOCK | O_NOFOLLOW` and verifies
 * pre-open and post-open inode identity against the opened descriptor before returning it.
 */
export async function openContainedFileInBrain(
  brainDir: string,
  targetPath: string
): Promise<ContainedOpenResult> {
  const realBrain = await resolveRealBrainDir(brainDir)
  if (!realBrain) {
    return { ok: false, error: 'not_found' }
  }
  if (!targetPath) {
    return { ok: false, error: 'forbidden' }
  }
  let realTarget: string
  try {
    realTarget = await realpath(targetPath)
  } catch (error) {
    const code = errorCodeOf(error)
    if (isEnoentCode(code)) {
      return { ok: false, error: 'not_found' }
    }
    return { ok: false, error: isAlwaysTransientCode(code) ? 'transient' : 'forbidden' }
  }
  if (!isInsideRealDir(realBrain, realTarget)) {
    return { ok: false, error: 'forbidden' }
  }
  let preStat: Stats
  try {
    preStat = await lstat(realTarget)
  } catch (error) {
    const code = errorCodeOf(error)
    if (isEnoentCode(code)) {
      return { ok: false, error: 'not_found' }
    }
    return { ok: false, error: isContainedTransientCode(code) ? 'transient' : 'forbidden' }
  }
  if (!preStat.isFile()) {
    return { ok: false, error: 'forbidden' }
  }
  let handle: FileHandle | null = null
  try {
    handle = await open(realTarget, CONTAINED_OPEN_FLAGS)
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || !sameFileIdentity(fdStat, preStat)) {
      await handle.close().catch(() => {})
      return { ok: false, error: 'forbidden' }
    }
    const postReal = await realpath(targetPath)
    if (!isInsideRealDir(realBrain, postReal) || postReal !== realTarget) {
      await handle.close().catch(() => {})
      return { ok: false, error: 'forbidden' }
    }
    const postStat = await lstat(postReal)
    if (!postStat.isFile() || !sameFileIdentity(postStat, fdStat)) {
      await handle.close().catch(() => {})
      return { ok: false, error: 'forbidden' }
    }
    return { ok: true, handle, realPath: realTarget, stat: fdStat }
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {})
    }
    const code = errorCodeOf(error)
    if (isEnoentCode(code)) {
      return { ok: false, error: 'not_found' }
    }
    if (code === 'ELOOP') {
      return { ok: false, error: 'forbidden' }
    }
    if (isContainedTransientCode(code)) {
      return { ok: false, error: 'transient' }
    }
    return { ok: false, error: 'error' }
  }
}

/** Reads a bounded regular file strictly contained inside `realpath(brainDir)` via one handle. */
export async function readContainedBoundedFile(
  brainDir: string,
  targetPath: string,
  maxBytes: number
): Promise<BoundedHandleRead> {
  const opened = await openContainedFileInBrain(brainDir, targetPath)
  if (!opened.ok) {
    if (opened.error === 'transient') {
      return { kind: 'transient' }
    }
    return { kind: opened.error === 'error' ? 'error' : 'missing' }
  }
  try {
    return await readBoundedFromHandle(opened.handle, opened.stat, maxBytes)
  } finally {
    await opened.handle.close().catch(() => {})
  }
}

type CachedEntry = {
  mtimeMs: number
  size: number
  ino: number
  dev: number
  text: string
  contentHash: string
}

/** Bounded LRU cache for small JSON/text files inside brain/, guarding against same-ms racy writes. */
export class RacyStatTextCache {
  private readonly entries = new Map<string, CachedEntry>()
  private readonly maxEntries: number

  constructor(maxEntries = 256) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  async read(brainDir: string, filePath: string, maxBytes: number): Promise<CachedTextReadResult> {
    const opened = await openContainedFileInBrain(brainDir, filePath)
    if (!opened.ok) {
      if (opened.error === 'transient') {
        return { kind: 'transient' }
      }
      this.entries.delete(filePath)
      return { kind: opened.error === 'error' ? 'error' : 'missing' }
    }
    try {
      const st = opened.stat
      const cached = this.entries.get(filePath)
      const racy = Date.now() - st.mtimeMs < RACY_STAT_WINDOW_MS
      if (
        cached &&
        !racy &&
        cached.mtimeMs === st.mtimeMs &&
        cached.size === st.size &&
        cached.ino === st.ino &&
        cached.dev === st.dev &&
        st.size <= maxBytes
      ) {
        this.entries.delete(filePath)
        this.entries.set(filePath, cached)
        return {
          kind: 'ok',
          text: cached.text,
          mtimeMs: cached.mtimeMs,
          size: cached.size,
          ino: cached.ino,
          contentHash: cached.contentHash
        }
      }
      const read = await readBoundedFromHandle(opened.handle, st, maxBytes)
      if (read.kind !== 'ok') {
        if (read.kind !== 'transient') {
          this.entries.delete(filePath)
        }
        return read
      }
      const entry: CachedEntry = {
        mtimeMs: read.mtimeMs,
        size: read.size,
        ino: read.ino,
        dev: read.dev,
        text: read.buffer.toString('utf8'),
        contentHash: sha256Short(read.buffer)
      }
      this.entries.delete(filePath)
      this.entries.set(filePath, entry)
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value
        if (oldest === undefined) {
          break
        }
        this.entries.delete(oldest)
      }
      return {
        kind: 'ok',
        text: entry.text,
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        ino: entry.ino,
        contentHash: entry.contentHash
      }
    } finally {
      await opened.handle.close().catch(() => {})
    }
  }
}
