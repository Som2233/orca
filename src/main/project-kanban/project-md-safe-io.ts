import fs from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { isCanonicalPathContained } from '../runtime/workspaces/task-folder/task-folder-symlink'

/**
 * Decodes a UTF-8 buffer slice without splitting a trailing multi-byte sequence
 * (such as 3-byte CJK or 4-byte emoji) into U+FFFD at a byte cap boundary.
 */
export function decodeUtf8BoundedSlice(buffer: Buffer, bytesRead: number): string {
  if (bytesRead <= 0) {
    return ''
  }
  const decoder = new StringDecoder('utf8')
  return decoder.write(buffer.subarray(0, bytesRead))
}

export type ContainedProjectFilePathResult =
  | {
      ok: true
      targetPath: string
      exists: boolean
      canonicalFilePath: string | null
    }
  | {
      ok: false
      reason: 'invalid' | 'outside_root' | 'symlink' | 'not_directory' | 'not_file'
    }

/**
 * Walks every existing path segment from `canonicalRoot` toward `relativePath` using `lstat`
 * and `realpath`, rejecting symlinks, Windows junctions, non-directory ancestors, and root escapes
 * before any directory creation or file read/write occurs.
 */
export async function validateContainedProjectFilePath(
  canonicalRoot: string,
  relativePath: string
): Promise<ContainedProjectFilePathResult> {
  const trimmed = relativePath.trim()
  if (!trimmed || path.isAbsolute(trimmed)) {
    return { ok: false, reason: 'invalid' }
  }
  const targetPath = path.resolve(canonicalRoot, trimmed)
  if (!isCanonicalPathContained(targetPath, canonicalRoot)) {
    return { ok: false, reason: 'outside_root' }
  }
  const rel = path.relative(canonicalRoot, targetPath)
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, reason: 'outside_root' }
  }
  const segments = rel.split(path.sep).filter(Boolean)
  if (segments.length === 0) {
    return { ok: false, reason: 'invalid' }
  }

  let current = canonicalRoot
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]!)
    const isLeaf = i === segments.length - 1
    let stat: Awaited<ReturnType<typeof fs.lstat>>
    try {
      stat = await fs.lstat(current)
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return { ok: true, targetPath, exists: false, canonicalFilePath: null }
      }
      return { ok: false, reason: 'invalid' }
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: 'symlink' }
    }
    if (!isLeaf && !stat.isDirectory()) {
      return { ok: false, reason: 'not_directory' }
    }
    if (isLeaf && !stat.isFile()) {
      return { ok: false, reason: 'not_file' }
    }
    const realCurrent = await fs.realpath(current).catch(() => null)
    if (!realCurrent || !isCanonicalPathContained(realCurrent, canonicalRoot)) {
      return { ok: false, reason: 'outside_root' }
    }
    if (isLeaf) {
      return { ok: true, targetPath, exists: true, canonicalFilePath: realCurrent }
    }
  }

  return { ok: true, targetPath, exists: false, canonicalFilePath: null }
}
