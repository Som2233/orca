import fs from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { buildBotBoundProjectInstructions } from '../bots/bot-project-session-context'
import {
  DEFAULT_PROJECT_MD_FILENAME,
  ensureProjectMdTemplate,
  inspectProjectMdMetadata,
  MAX_PROJECT_MD_BYTES,
  readProjectMdDocument,
  writeProjectMdDocument
} from './project-md'

function makeProject(
  rootPath: string,
  instructionsPath?: string
): { project: Project; repo: Repo } {
  const repo: Repo = {
    id: 'repo-docs',
    path: rootPath,
    displayName: 'Docs Project',
    badgeColor: '#6366f1',
    addedAt: 1,
    kind: 'folder',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }
  const project: Project = {
    id: 'proj-docs',
    displayName: 'Docs Project',
    badgeColor: '#6366f1',
    kind: 'folder',
    sourceRepoIds: [repo.id],
    members: [
      {
        id: 'member-docs',
        displayName: 'Docs Project',
        kind: 'folder',
        repoId: repo.id,
        sourcePath: rootPath
      }
    ],
    ...(instructionsPath ? { config: { instructionsPath } } : {}),
    createdAt: 1,
    updatedAt: 1
  }
  return { project, repo }
}

describe('PROJECT.md discovery and bounded bot session context injection', () => {
  const tempDirs: string[] = []

  const makeTempDir = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'orca-project-md-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('auto-discovers PROJECT.md when project.config.instructionsPath is unset', async () => {
    const root = makeTempDir()
    await fs.writeFile(
      path.join(root, DEFAULT_PROJECT_MD_FILENAME),
      '# Docs Project\n\n## Goals\nKeep API references accurate.\n',
      'utf8'
    )
    const { project, repo } = makeProject(root)

    const block = await buildBotBoundProjectInstructions(
      { projectId: project.id },
      {
        getProjects: () => [project],
        getRepo: (id) => (id === repo.id ? repo : undefined)
      }
    )

    expect(block).toContain('## Bound Project')
    expect(block).toContain('### Project Instructions (`PROJECT.md`)')
    expect(block).toContain('<project-instructions>')
    expect(block).toContain('Keep API references accurate.')
  })

  it('preserves explicit project.config.instructionsPath precedence over PROJECT.md', async () => {
    const root = makeTempDir()
    await fs.writeFile(path.join(root, 'PROJECT.md'), 'Default project doc', 'utf8')
    await fs.writeFile(path.join(root, 'CUSTOM_GUIDE.md'), 'Custom guide instructions', 'utf8')
    const { project, repo } = makeProject(root, 'CUSTOM_GUIDE.md')

    const block = await buildBotBoundProjectInstructions(
      { projectId: project.id },
      {
        getProjects: () => [project],
        getRepo: (id) => (id === repo.id ? repo : undefined)
      }
    )

    expect(block).toContain('### Project Instructions (`CUSTOM_GUIDE.md`)')
    expect(block).toContain('Custom guide instructions')
    expect(block).not.toContain('Default project doc')
  })

  it('bounds PROJECT.md reads to 32 KB, reports truncation without trimming, and avoids U+FFFD on multi-byte boundaries', async () => {
    const root = makeTempDir()
    // 32,767 ASCII bytes + 3-byte CJK + 4-byte emoji forces a mid-character boundary cut at 32,768.
    const prefix = `  ${'A'.repeat(MAX_PROJECT_MD_BYTES - 3)}`
    const oversized = `${prefix}中🚀tail\n\n`
    await fs.writeFile(path.join(root, 'PROJECT.md'), oversized, 'utf8')
    const expectedTotalBytes = Buffer.byteLength(oversized, 'utf8')

    const doc = await readProjectMdDocument('proj-docs', root)
    expect(doc.exists).toBe(true)
    expect(doc.truncated).toBe(true)
    expect(doc.totalBytes).toBe(expectedTotalBytes)
    expect(doc.content.startsWith('  AA')).toBe(true)
    expect(doc.content).not.toContain('\uFFFD')
    expect(Buffer.byteLength(doc.content, 'utf8')).toBeLessThanOrEqual(MAX_PROJECT_MD_BYTES)

    // 4-byte emoji straddling the exact 32 KB cut produces zero replacement characters in both PROJECT.md and instructionsPath.
    const emojiDoc = `${'B'.repeat(MAX_PROJECT_MD_BYTES - 2)}🚀after`
    await fs.writeFile(path.join(root, 'EMOJI.md'), emojiDoc, 'utf8')
    const { project, repo } = makeProject(root, 'EMOJI.md')
    const botBlock = await buildBotBoundProjectInstructions(
      { projectId: project.id },
      {
        getProjects: () => [project],
        getRepo: (id) => (id === repo.id ? repo : undefined)
      }
    )
    expect(botBlock).not.toBeNull()
    expect(botBlock).not.toContain('\uFFFD')

    // Small file preserves leading and trailing formatting verbatim for editor display.
    const formatted = '  \n# Indented Header\nBody line  \n\n'
    await fs.writeFile(path.join(root, 'FORMATTED.md'), formatted, 'utf8')
    const formattedDoc = await readProjectMdDocument('proj-docs', root, 'FORMATTED.md')
    expect(formattedDoc.exists).toBe(true)
    expect(formattedDoc.truncated).toBe(false)
    expect(formattedDoc.totalBytes).toBe(Buffer.byteLength(formatted, 'utf8'))
    expect(formattedDoc.content).toBe(formatted)

    await expect(writeProjectMdDocument(root, '# Escaped', '../outside.md')).rejects.toThrow(
      /remain inside the project root/i
    )
  })

  it('blocks symlink/junction ancestor escape before mkdir and does not leak out-of-bounds existence on read', async () => {
    const base = makeTempDir()
    const root = path.join(base, 'project-root')
    const outside = path.join(base, 'outside-target')
    await fs.mkdir(root, { recursive: true })
    await fs.mkdir(outside, { recursive: true })

    // Create a real file outside root and verify readProjectMdDocument silently returns non-existent with filePath: null.
    await fs.writeFile(path.join(outside, 'secret.md'), '# Secret Outside File\n', 'utf8')
    const escapedRead = await readProjectMdDocument(
      'proj-docs',
      root,
      '../outside-target/secret.md'
    )
    expect(escapedRead).toMatchObject({
      exists: false,
      filePath: null,
      content: '',
      truncated: false,
      totalBytes: 0
    })

    // Create an ancestor directory link (Windows junction / POSIX symlink) pointing outside root.
    const linkDir = path.join(root, 'linked-docs')
    await fs.symlink(outside, linkDir, process.platform === 'win32' ? 'junction' : 'dir')

    await expect(
      writeProjectMdDocument(root, '# Escape Attempt', 'linked-docs/nested/PROJECT.md')
    ).rejects.toThrow(/symbolic link|remain inside/i)

    // Crucially, fs.mkdir must NOT have created `nested` inside `outside`.
    const nestedStat = await fs.lstat(path.join(outside, 'nested')).catch(() => null)
    expect(nestedStat).toBeNull()

    // Reading through the linked ancestor also silently returns non-existent with filePath: null.
    const linkedRead = await readProjectMdDocument('proj-docs', root, 'linked-docs/secret.md')
    expect(linkedRead).toMatchObject({
      exists: false,
      filePath: null,
      content: '',
      truncated: false,
      totalBytes: 0
    })

    // Bot session instructions must also ignore files behind a symlinked ancestor.
    const { project, repo } = makeProject(root, 'linked-docs/secret.md')
    const botBlock = await buildBotBoundProjectInstructions(
      { projectId: project.id },
      {
        getProjects: () => [project],
        getRepo: (id) => (id === repo.id ? repo : undefined)
      }
    )
    expect(botBlock).not.toContain('Secret Outside File')
  })

  it('creates starter PROJECT.md only when missing and never overwrites an existing file', async () => {
    const root = makeTempDir()

    const first = await ensureProjectMdTemplate(root, 'Docs Project')
    expect(first.created).toBe(true)

    const meta = await inspectProjectMdMetadata(root)
    expect(meta.hasProjectMd).toBe(true)
    expect(meta.projectMdExcerpt).toContain('Define the core outcomes')

    await fs.writeFile(path.join(root, 'PROJECT.md'), '# Existing Custom Context\n', 'utf8')
    const second = await ensureProjectMdTemplate(root, 'Docs Project')
    expect(second.created).toBe(false)

    const after = await fs.readFile(path.join(root, 'PROJECT.md'), 'utf8')
    expect(after).toBe('# Existing Custom Context\n')
  })
})
