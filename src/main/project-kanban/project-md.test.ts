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

  it('bounds PROJECT.md reads to 32 KB and rejects path traversal writes', async () => {
    const root = makeTempDir()
    const oversized = 'A'.repeat(MAX_PROJECT_MD_BYTES + 4096)
    await fs.writeFile(path.join(root, 'PROJECT.md'), oversized, 'utf8')

    const doc = await readProjectMdDocument('proj-docs', root)
    expect(doc.exists).toBe(true)
    expect(Buffer.byteLength(doc.content, 'utf8')).toBe(MAX_PROJECT_MD_BYTES)

    await expect(writeProjectMdDocument(root, '# Escaped', '../outside.md')).rejects.toThrow(
      /remain inside the project root/i
    )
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
