// SHA-256 CAS deliverable library reader & draft-collapsing deduplicator (SRC-36).
import { constants } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import {
  DELIVERABLES_CAS_DIR_NAME,
  NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES,
  type DeliverableArtifactExtension,
  type DeliverableArtifactMimeKind
} from '../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import {
  deliverableArtifactExtension,
  deliverableArtifactMimeKind,
  isTextPreviewableDeliverableArtifact
} from '../../../../../shared/native-chat/artifacts/native-chat-deliverable-artifact-directive'
import { readBoundedTextPreview } from '../../../../native-chat/conversation-files/native-chat-deliverable-artifact-preview'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { extractMarkdownArtifactMetadata } from '../orchestration/messaging/reply-artifact-metadata'

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/
const DRAFT_SUFFIX_PATTERN = /(?:[-_.\s](?:draft|wip|tmp|temp|v\d+))$/i
const OPEN_READ_FLAGS =
  constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)

export type CasDeliverableDraftItem = {
  sha256: string
  fileName: string
  title: string
  sizeBytes: number
  mimeKind: DeliverableArtifactMimeKind
  updatedAt: number
  resolvedPath: string
}

export type CasDeliverableLibraryItem = {
  sha256: string
  fileName: string
  title: string
  summary: string | null
  sizeBytes: number
  extension: DeliverableArtifactExtension
  mimeKind: DeliverableArtifactMimeKind
  previewable: boolean
  updatedAt: number
  resolvedPath: string
  duplicateNames: string[]
  collapsedDrafts: CasDeliverableDraftItem[]
}

export type CasDeliverableReadResult = {
  ok: true
  sha256: string
  fileName: string
  resolvedPath: string
  sizeBytes: number
  extension: DeliverableArtifactExtension
  mimeKind: DeliverableArtifactMimeKind
  previewable: boolean
  truncated: boolean
  previewText?: string
}

function normalizeDeliverableGroupKey(fileName: string): string {
  const ext = extname(fileName)
  const rawStem = basename(fileName, ext).trim().toLowerCase()
  const stripped = rawStem.replace(DRAFT_SUFFIX_PATTERN, '').replace(/[-_.\s]+$/, '')
  return `${stripped || rawStem}${ext.toLowerCase()}`
}

function isLikelyDraftName(fileName: string): boolean {
  const ext = extname(fileName)
  const stem = basename(fileName, ext).trim()
  return DRAFT_SUFFIX_PATTERN.test(stem)
}

async function resolveSafeCasRoot(userDataPath?: string): Promise<string | null> {
  const root = join(userDataPath ?? getProfileUserDataPath(), DELIVERABLES_CAS_DIR_NAME)
  const stat = await fsp.lstat(root).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    return null
  }
  return fsp.realpath(root)
}

async function readMarkdownMetaBrief(
  filePath: string
): Promise<{ title?: string; summary?: string }> {
  const handle = await fsp.open(filePath, OPEN_READ_FLAGS).catch(() => null)
  if (!handle) {
    return {}
  }
  try {
    const stat = await handle.stat()
    const preview = await readBoundedTextPreview(handle, 4_096, stat.size)
    return preview ? extractMarkdownArtifactMetadata(preview.text) : {}
  } finally {
    await handle.close()
  }
}

/**
 * Scans `<userData>/deliverables-cas/<sha256>/`, deduplicates identically-hashed files across
 * bots/sessions, and collapses intermediate drafts under the final verified deliverable.
 * Independent of chat lifecycle so deleted Track 3/4 ephemeral sessions never lose deliverables.
 */
export async function listCasDeliverables(
  options: {
    userDataPath?: string
    query?: string
    limit?: number
  } = {}
): Promise<{ items: CasDeliverableLibraryItem[]; totalUniqueHashes: number }> {
  const casRoot = await resolveSafeCasRoot(options.userDataPath)
  if (!casRoot) {
    return { items: [], totalUniqueHashes: 0 }
  }

  const hashDirs = await fsp.readdir(casRoot, { withFileTypes: true }).catch(() => [])
  const uniqueByHash: CasDeliverableLibraryItem[] = []

  for (const dirEntry of hashDirs) {
    if (!dirEntry.isDirectory() || !SHA256_HEX_PATTERN.test(dirEntry.name)) {
      continue
    }
    const sha256 = dirEntry.name
    const hashDirPath = join(casRoot, sha256)
    const dirStat = await fsp.lstat(hashDirPath).catch(() => null)
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      continue
    }
    const hashDirReal = await fsp.realpath(hashDirPath).catch(() => null)
    if (!hashDirReal || dirname(hashDirReal) !== casRoot) {
      continue
    }
    const files = await fsp.readdir(hashDirReal, { withFileTypes: true }).catch(() => [])
    const candidates: {
      fileName: string
      resolvedPath: string
      sizeBytes: number
      updatedAt: number
      extension: DeliverableArtifactExtension
      mimeKind: DeliverableArtifactMimeKind
    }[] = []

    for (const entry of files) {
      if (!entry.isFile() || entry.name.startsWith('.tmp-')) {
        continue
      }
      const extension = deliverableArtifactExtension(entry.name)
      if (!extension) {
        continue
      }
      const filePath = join(hashDirReal, entry.name)
      const stat = await fsp.lstat(filePath).catch(() => null)
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        continue
      }
      candidates.push({
        fileName: entry.name,
        resolvedPath: filePath,
        sizeBytes: stat.size,
        updatedAt: Math.round(stat.mtimeMs),
        extension,
        mimeKind: deliverableArtifactMimeKind(extension)
      })
    }

    if (candidates.length === 0) {
      continue
    }
    candidates.sort((a, b) => {
      const aDraft = isLikelyDraftName(a.fileName) ? 1 : 0
      const bDraft = isLikelyDraftName(b.fileName) ? 1 : 0
      return aDraft - bDraft || b.updatedAt - a.updatedAt || a.fileName.localeCompare(b.fileName)
    })
    const primary = candidates[0]!
    const mdMeta =
      primary.mimeKind === 'markdown' ? await readMarkdownMetaBrief(primary.resolvedPath) : {}

    uniqueByHash.push({
      sha256,
      fileName: primary.fileName,
      title: mdMeta.title ?? primary.fileName,
      summary: mdMeta.summary ?? null,
      sizeBytes: primary.sizeBytes,
      extension: primary.extension,
      mimeKind: primary.mimeKind,
      previewable: isTextPreviewableDeliverableArtifact(primary.fileName),
      updatedAt: primary.updatedAt,
      resolvedPath: primary.resolvedPath,
      duplicateNames: candidates.slice(1).map((entry) => entry.fileName),
      collapsedDrafts: []
    })
  }

  // Collapse intermediate drafts under the final verified deliverable sharing the same stem
  const groups = new Map<string, CasDeliverableLibraryItem[]>()
  for (const item of uniqueByHash) {
    const key = normalizeDeliverableGroupKey(item.fileName)
    const list = groups.get(key) ?? []
    list.push(item)
    groups.set(key, list)
  }

  const collapsed: CasDeliverableLibraryItem[] = []
  for (const group of groups.values()) {
    group.sort((a, b) => {
      const aDraft = isLikelyDraftName(a.fileName) ? 1 : 0
      const bDraft = isLikelyDraftName(b.fileName) ? 1 : 0
      return aDraft - bDraft || b.updatedAt - a.updatedAt || a.sha256.localeCompare(b.sha256)
    })
    const finalItem = group[0]!
    const drafts: CasDeliverableDraftItem[] = group.slice(1).map((entry) => ({
      sha256: entry.sha256,
      fileName: entry.fileName,
      title: entry.title,
      sizeBytes: entry.sizeBytes,
      mimeKind: entry.mimeKind,
      updatedAt: entry.updatedAt,
      resolvedPath: entry.resolvedPath
    }))
    collapsed.push({
      ...finalItem,
      collapsedDrafts: drafts
    })
  }

  collapsed.sort((a, b) => b.updatedAt - a.updatedAt || a.fileName.localeCompare(b.fileName))
  const q = options.query?.trim().toLowerCase()
  const filtered = q
    ? collapsed.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.fileName.toLowerCase().includes(q) ||
          (item.summary?.toLowerCase().includes(q) ?? false) ||
          item.sha256.startsWith(q)
      )
    : collapsed

  const limit = options.limit ?? 200
  return {
    items: filtered.slice(0, limit),
    totalUniqueHashes: uniqueByHash.length
  }
}

/** Reads a single CAS deliverable file safely with bounded UTF-8 text preview. */
export async function readCasDeliverable(options: {
  sha256: string
  fileName: string
  includePreview?: boolean
  userDataPath?: string
}): Promise<CasDeliverableReadResult> {
  if (!SHA256_HEX_PATTERN.test(options.sha256)) {
    throw new Error('Invalid deliverable sha256 digest.')
  }
  const safeName = basename(options.fileName)
  if (!safeName || safeName !== options.fileName || safeName.includes('..')) {
    throw new Error('Invalid deliverable file name.')
  }
  const extension = deliverableArtifactExtension(safeName)
  if (!extension) {
    throw new Error('Unsupported deliverable extension.')
  }
  const casRoot = await resolveSafeCasRoot(options.userDataPath)
  if (!casRoot) {
    throw new Error('Deliverables CAS directory does not exist.')
  }
  const hashDir = join(casRoot, options.sha256)
  const hashDirReal = await fsp.realpath(hashDir).catch(() => null)
  if (!hashDirReal || dirname(hashDirReal) !== casRoot) {
    throw new Error('Deliverable hash directory not found.')
  }
  const filePath = join(hashDirReal, safeName)
  const stat = await fsp.lstat(filePath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Deliverable file not found.')
  }
  const resolvedPath = await fsp.realpath(filePath)
  if (dirname(resolvedPath) !== hashDirReal) {
    throw new Error('Deliverable path failed containment check.')
  }

  const mimeKind = deliverableArtifactMimeKind(extension)
  const previewable = isTextPreviewableDeliverableArtifact(safeName)
  if (!previewable || options.includePreview === false) {
    return {
      ok: true,
      sha256: options.sha256,
      fileName: safeName,
      resolvedPath,
      sizeBytes: stat.size,
      extension,
      mimeKind,
      previewable,
      truncated: false
    }
  }

  const handle = await fsp.open(resolvedPath, OPEN_READ_FLAGS)
  try {
    const preview = await readBoundedTextPreview(
      handle,
      NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES,
      stat.size
    )
    return {
      ok: true,
      sha256: options.sha256,
      fileName: safeName,
      resolvedPath,
      sizeBytes: stat.size,
      extension,
      mimeKind,
      previewable,
      truncated: preview?.truncated ?? false,
      ...(preview ? { previewText: preview.text } : {})
    }
  } finally {
    await handle.close()
  }
}
