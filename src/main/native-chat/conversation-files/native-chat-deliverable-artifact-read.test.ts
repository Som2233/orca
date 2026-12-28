import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES } from '../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { resolveLocalFileRequestPath } from '../../ipc/filesystem/access/local-file-access-resolution'
import { resolveOwnedPathTarget } from '../../ipc/shell/shell-owned-path-target'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  readNativeChatDeliverableArtifactFile,
  trimIncompleteTrailingUtf8
} from './native-chat-deliverable-artifact-read'

const createdRoots: string[] = []

async function makeTempScratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-artifact-read-'))
  createdRoots.push(root)
  const scratch = join(root, 'scratch')
  await mkdir(join(scratch, 'deliverables'), { recursive: true })
  return scratch
}

afterEach(async () => {
  while (createdRoots.length > 0) {
    const dir = createdRoots.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('readNativeChatDeliverableArtifactFile', () => {
  it('reads metadata and bounded UTF-8 text preview from deliverables/ and scratch root', async () => {
    const scratch = await makeTempScratch()
    const reportPath = join(scratch, 'deliverables', 'report.md')
    await writeFile(reportPath, '# Architecture Report\n\nBody text.', 'utf8')

    const withPreview = await readNativeChatDeliverableArtifactFile(
      scratch,
      'deliverables/report.md',
      { includePreview: true }
    )
    expect(withPreview).toMatchObject({
      ok: true,
      exists: true,
      file: 'deliverables/report.md',
      name: 'report.md',
      resolvedPath: reportPath,
      extension: '.md',
      mimeKind: 'markdown',
      previewable: true,
      truncated: false,
      previewText: '# Architecture Report\n\nBody text.'
    })

    const metaOnly = await readNativeChatDeliverableArtifactFile(
      scratch,
      'deliverables/report.md',
      { includePreview: false }
    )
    expect(metaOnly).toMatchObject({
      ok: true,
      exists: true,
      previewable: true,
      truncated: false
    })
    if (metaOnly.ok) {
      expect(metaOnly.previewText).toBeUndefined()
    }

    // Bare filename in scratch root resolves directly.
    const rootNotePath = join(scratch, 'root-note.md')
    await writeFile(rootNotePath, '# Root Note', 'utf8')
    const rootNote = await readNativeChatDeliverableArtifactFile(scratch, 'root-note.md', {
      includePreview: true
    })
    expect(rootNote).toMatchObject({
      ok: true,
      exists: true,
      file: 'root-note.md',
      name: 'root-note.md',
      resolvedPath: rootNotePath,
      previewText: '# Root Note'
    })

    // Bare filename absent from scratch root falls back safely to deliverables/<name>.
    const bareFallback = await readNativeChatDeliverableArtifactFile(scratch, 'report.md', {
      includePreview: true
    })
    expect(bareFallback).toMatchObject({
      ok: true,
      exists: true,
      file: 'report.md',
      name: 'report.md',
      resolvedPath: reportPath,
      previewText: '# Architecture Report\n\nBody text.'
    })

    // Forward-slash folder spellings on Windows still canonicalize and resolve cleanly.
    const forwardSlashScratch = scratch.replaceAll('\\', '/')
    const crossSep = await readNativeChatDeliverableArtifactFile(
      forwardSlashScratch,
      'deliverables/report.md',
      { includePreview: false }
    )
    expect(crossSep).toMatchObject({
      ok: true,
      exists: true,
      file: 'deliverables/report.md',
      name: 'report.md'
    })
  })

  it('truncates oversized UTF-8 text cleanly at 512 KiB without breaking multibyte characters', async () => {
    const scratch = await makeTempScratch()
    const prefix = Buffer.alloc(NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES - 1, 'a')
    // 3-byte UTF-8 character straddling the 512 KiB boundary
    const boundary = Buffer.from('中extra', 'utf8')
    await writeFile(join(scratch, 'deliverables', 'large.md'), Buffer.concat([prefix, boundary]))

    const result = await readNativeChatDeliverableArtifactFile(scratch, 'deliverables/large.md', {
      includePreview: true
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.truncated).toBe(true)
      expect(result.previewable).toBe(true)
      expect(result.previewText?.length).toBe(NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES - 1)
      expect(result.previewText?.includes('\uFFFD')).toBe(false)
    }

    const partialEmoji = Buffer.from('😀', 'utf8').subarray(0, 2)
    expect(trimIncompleteTrailingUtf8(partialEmoji).length).toBe(0)
  })

  it('returns metadata without text preview for binary formats like PDF and PNG', async () => {
    const scratch = await makeTempScratch()
    await writeFile(join(scratch, 'deliverables', 'deck.pdf'), Buffer.from('%PDF-1.7\0binary'))

    const result = await readNativeChatDeliverableArtifactFile(scratch, 'deliverables/deck.pdf', {
      includePreview: true
    })
    expect(result).toMatchObject({
      ok: true,
      exists: true,
      extension: '.pdf',
      mimeKind: 'pdf',
      previewable: false,
      truncated: false
    })
    if (result.ok) {
      expect(result.previewText).toBeUndefined()
    }
  })

  it('rejects path traversal, missing files, and symlinked files or deliverables directories', async () => {
    const scratch = await makeTempScratch()
    const outsideFile = join(scratch, '..', 'secret.md')
    await writeFile(outsideFile, 'secret', 'utf8')

    expect(await readNativeChatDeliverableArtifactFile(scratch, '../secret.md')).toEqual({
      ok: false,
      error: 'outside_folder'
    })
    expect(await readNativeChatDeliverableArtifactFile(scratch, 'deliverables/missing.md')).toEqual(
      {
        ok: false,
        error: 'not_found'
      }
    )

    const linkedFile = join(scratch, 'deliverables', 'linked.md')
    try {
      await symlink(outsideFile, linkedFile)
      expect(
        await readNativeChatDeliverableArtifactFile(scratch, 'deliverables/linked.md')
      ).toEqual({
        ok: false,
        error: 'outside_folder'
      })
      expect(await readNativeChatDeliverableArtifactFile(scratch, 'linked.md')).toEqual({
        ok: false,
        error: 'outside_folder'
      })
    } catch {
      // Skip symlink creation assertion on environments without symlink privileges.
    }

    const scratchWithLinkedDir = join(scratch, '..', 'scratch-symlink-dir')
    await mkdir(scratchWithLinkedDir, { recursive: true })
    const externalDir = join(scratch, '..', 'external-dir')
    await mkdir(externalDir, { recursive: true })
    await writeFile(join(externalDir, 'report.md'), '# Outside', 'utf8')
    try {
      await symlink(externalDir, join(scratchWithLinkedDir, 'deliverables'), 'junction')
      expect(
        await readNativeChatDeliverableArtifactFile(scratchWithLinkedDir, 'deliverables/report.md')
      ).toEqual({
        ok: false,
        error: 'outside_folder'
      })
      expect(
        await readNativeChatDeliverableArtifactFile(scratchWithLinkedDir, 'report.md')
      ).toEqual({
        ok: false,
        error: 'outside_folder'
      })
    } catch {
      // Skip symlink creation assertion on environments without symlink privileges.
    }
  })

  it('authorizes bot-session scratch deliverables outside bot home via user-file and shell reveal while keeping ungranted outside paths blocked', async () => {
    const scratch = await makeTempScratch()
    const botHome = join(scratch, '..', 'bot-home')
    await mkdir(botHome, { recursive: true })
    const reportPath = join(scratch, 'deliverables', 'report.md')
    await writeFile(reportPath, '# Bot Deliverable', 'utf8')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these Store members.
    const store = {
      getRepos: () => [],
      getProjects: () => [],
      getProjectGroups: () => [{ id: 'g1', name: 'Bot', parentPath: botHome }],
      getFolderWorkspaces: () => [
        { id: 'bot-home-1', name: 'Bot', folderPath: botHome, projectGroupId: 'g1' }
      ],
      getSettings: () => ({ nestWorkspaces: false, workspaceDir: '' })
    } as unknown as RuntimeStore

    // Default project-root read without user-file stays blocked for outside paths.
    await expect(resolveLocalFileRequestPath(reportPath, undefined, store)).rejects.toThrow(
      /outside allowed directories/i
    )

    // Session-opened tab (`user-file` access) and local shell reveal both authorize the deliverable outside bot home.
    await expect(
      resolveLocalFileRequestPath(reportPath, { kind: 'user-file' }, store)
    ).resolves.toBe(reportPath)
    await expect(resolveOwnedPathTarget(reportPath, 'local', store)).resolves.toEqual({
      ok: true,
      path: reportPath
    })
  })
})
