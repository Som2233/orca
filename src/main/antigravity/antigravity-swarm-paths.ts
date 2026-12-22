// Safe conversation ID validation (flat UUIDs + nested v1/ IDs) and async realpath containment under brain/.

import { realpath, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

export const FLAT_CONVERSATION_ID_RE = /^[0-9a-f-]{8,}$/i
export const V1_REALM_RE = /^[A-Za-z0-9_-]{1,64}$/
export const V1_ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?$/
export const V1_LEAF_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export function isQualifiedSwarmConversationId(id: string): boolean {
  if (
    typeof id !== 'string' ||
    !id.startsWith('v1/') ||
    id.includes('..') ||
    id.includes('%') ||
    id.includes('\0') ||
    id.includes('\\')
  ) {
    return false
  }
  const parts = id.split('/')
  return (
    parts.length === 4 &&
    V1_REALM_RE.test(parts[1]) &&
    V1_ACTOR_RE.test(parts[2]) &&
    V1_LEAF_RE.test(parts[3])
  )
}

export function isValidSwarmConversationId(id: string): boolean {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.includes('..') ||
    id.includes('%') ||
    id.includes('\0') ||
    id.includes('\\')
  ) {
    return false
  }
  return FLAT_CONVERSATION_ID_RE.test(id) || isQualifiedSwarmConversationId(id)
}

function normalizeForPrefixComparison(filePath: string): string {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath
}

function dirPrefix(dirPath: string): string {
  const normalized = normalizeForPrefixComparison(dirPath)
  return normalized.endsWith(sep) ? normalized : `${normalized}${sep}`
}

export function isInsideRealDir(realParentDir: string, realTargetPath: string): boolean {
  return normalizeForPrefixComparison(realTargetPath).startsWith(dirPrefix(realParentDir))
}

export async function resolveRealBrainDir(brainDir: string): Promise<string | null> {
  try {
    const real = await realpath(brainDir)
    return (await stat(real)).isDirectory() ? real : null
  } catch {
    return null
  }
}

/** Resolves a subpath inside `<brainDir>/<convId>/...` with lexical prefix enforcement. */
export function resolveBrainSubpath(
  brainDir: string,
  convId: string,
  ...rel: string[]
): string | null {
  if (!brainDir || !isValidSwarmConversationId(convId)) {
    return null
  }
  const root = resolve(brainDir)
  const sub = resolve(root, ...convId.split('/'))
  if (!isInsideRealDir(root, sub)) {
    return null
  }
  const full = rel.length > 0 ? resolve(sub, ...rel) : sub
  return full === sub || isInsideRealDir(sub, full) ? full : null
}

/** Verifies `targetPath` exists and its `realpath` resides inside `realpath(brainDir)`. */
export async function isPathWithinRealBrain(
  brainDir: string,
  targetPath: string,
  requireRegularFile = false
): Promise<boolean> {
  const realBrain = await resolveRealBrainDir(brainDir)
  if (!realBrain || !targetPath) {
    return false
  }
  try {
    const realTarget = await realpath(targetPath)
    if (!isInsideRealDir(realBrain, realTarget)) {
      return false
    }
    return requireRegularFile ? (await stat(realTarget)).isFile() : true
  } catch {
    return false
  }
}
