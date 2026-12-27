import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isValidMemoryScopeKey } from '../../shared/memory/three-domain-memory-types'
import { resolveMemoryRoot, type ScopeMetadataRecord } from './three-domain-memory-root'

const execFileAsync = promisify(execFile)

export type ResolveScopeKeyInput = {
  explicitScopeKey?: string | null
  accountId?: string | null
  projectId?: string | null
  repoId?: string | null
  repoName?: string | null
  /** Local repository or linked Git worktree path; normalized via `git rev-parse --git-common-dir`. */
  repoPath?: string | null
  remoteUrl?: string | null
  memoryRoot?: string
  resolveGitCommonDir?: (cwd: string) => Promise<string | null>
  resolveGitOriginUrl?: (cwd: string) => Promise<string | null>
}

export function normalizeScopeSlug(raw: string, fallback = 'default'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : fallback
}

export function normalizeRemoteOriginUrl(rawUrl: string): string {
  let normalized = rawUrl.trim().toLowerCase()
  const scpLike = /^git@([^:]+):(.+)$/.exec(normalized)
  if (scpLike) {
    normalized = `https://${scpLike[1]}/${scpLike[2]}`
  }
  normalized = normalized.replace(/^ssh:\/\/git@/, 'https://')
  normalized = normalized.replace(/\/+$/, '').replace(/\.git$/, '')
  return normalized
}

function shortSha1(value: string): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 8)
}

async function defaultResolveGitCommonDir(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--git-common-dir'], {
      cwd,
      timeout: 5_000,
      windowsHide: true
    })
    const trimmed = stdout.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

async function defaultResolveGitOriginUrl(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['config', '--get', 'remote.origin.url'], {
      cwd,
      timeout: 5_000,
      windowsHide: true
    })
    const trimmed = stdout.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

/** Normalizes any Git worktree path to its shared main repository root using `git --git-common-dir`. */
export async function resolveMainRepoRootFromGitCommonDir(
  repoPath: string,
  resolveGitCommonDir: (cwd: string) => Promise<string | null> = defaultResolveGitCommonDir
): Promise<string> {
  const resolvedInput = resolve(repoPath)
  const commonDir = await resolveGitCommonDir(resolvedInput)
  if (!commonDir) {
    return resolvedInput
  }
  const resolvedCommon = isAbsolute(commonDir)
    ? resolve(commonDir)
    : resolve(resolvedInput, commonDir)
  if (basename(resolvedCommon).toLowerCase() === '.git') {
    return dirname(resolvedCommon)
  }
  return resolvedCommon
}

type IndexedScopeEntry = {
  folderKey: string
  metadata: ScopeMetadataRecord
  legacy: boolean
}

async function readIndexedScopeEntries(memoryRoot: string): Promise<IndexedScopeEntry[]> {
  const results: IndexedScopeEntry[] = []
  const scanDir = async (dir: string, metaFile: 'scope.json' | 'repo.json', legacy: boolean) => {
    const names = await fsp.readdir(dir).catch(() => [])
    for (const name of names) {
      if (!isValidMemoryScopeKey(name)) {
        continue
      }
      const raw = await fsp.readFile(join(dir, name, metaFile), 'utf8').catch(() => null)
      if (!raw) {
        continue
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          results.push({
            folderKey: name,
            metadata: parsed as ScopeMetadataRecord,
            legacy
          })
        }
      } catch {
        // Ignore malformed metadata files and continue scanning.
      }
    }
  }
  await scanDir(join(memoryRoot, 'scopes'), 'scope.json', false)
  await scanDir(join(memoryRoot, 'projects'), 'repo.json', true)
  return results
}

function entryKey(entry: IndexedScopeEntry): string {
  const raw = entry.metadata.scopeKey ?? entry.metadata.repoKey ?? entry.folderKey
  if (
    entry.legacy &&
    !raw.startsWith('repo-') &&
    !raw.startsWith('acct-') &&
    !raw.startsWith('proj-')
  ) {
    return `repo-${raw}`
  }
  return raw
}

function comparablePath(value: string): string {
  return normalizeRuntimePathForComparison(resolve(value)).toLowerCase()
}

function findMatchingIndexedScope(
  entries: readonly IndexedScopeEntry[],
  matcher: {
    repoId?: string | null
    projectId?: string | null
    accountId?: string | null
    mainRepoRoot?: string | null
    normalizedRemote?: string | null
  }
): string | null {
  const targetPath = matcher.mainRepoRoot ? comparablePath(matcher.mainRepoRoot) : null
  for (const entry of entries) {
    const meta = entry.metadata
    if (matcher.accountId && meta.accountId === matcher.accountId) {
      return entryKey(entry)
    }
    if (matcher.repoId && meta.orcaRepoId === matcher.repoId) {
      return entryKey(entry)
    }
    if (matcher.projectId && meta.projectId === matcher.projectId) {
      return entryKey(entry)
    }
    if (targetPath && meta.paths) {
      for (const candidate of Object.values(meta.paths)) {
        if (
          typeof candidate === 'string' &&
          candidate.trim().length > 0 &&
          comparablePath(candidate) === targetPath
        ) {
          return entryKey(entry)
        }
      }
    }
    if (
      matcher.normalizedRemote &&
      Array.isArray(meta.remotes) &&
      meta.remotes.some(
        (remote) =>
          typeof remote === 'string' &&
          normalizeRemoteOriginUrl(remote) === matcher.normalizedRemote
      )
    ) {
      return entryKey(entry)
    }
  }
  return null
}

/**
 * Resolves a deterministic memory scope key across account (`acct-*`), project (`proj-*`),
 * and repository (`repo-*`) scopes, normalizing concurrent Git worktrees to their main repository.
 */
export async function resolveScopeKey(input: ResolveScopeKeyInput): Promise<string> {
  if (input.explicitScopeKey && input.explicitScopeKey.trim().length > 0) {
    const trimmed = input.explicitScopeKey.trim()
    if (!isValidMemoryScopeKey(trimmed)) {
      throw new Error(`Invalid explicit memory scope key: "${input.explicitScopeKey}"`)
    }
    return trimmed
  }

  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: input.memoryRoot })
  const entries = await readIndexedScopeEntries(memoryRoot)

  if (input.accountId && input.accountId.trim().length > 0) {
    const accountId = input.accountId.trim()
    const matched = findMatchingIndexedScope(entries, { accountId })
    if (matched) {
      return matched
    }
    const slug = normalizeScopeSlug(accountId)
    return slug.startsWith('acct-') ? slug : `acct-${slug}`
  }

  if (input.repoPath || input.repoId || input.remoteUrl) {
    const mainRepoRoot = input.repoPath
      ? await resolveMainRepoRootFromGitCommonDir(
          input.repoPath,
          input.resolveGitCommonDir ?? defaultResolveGitCommonDir
        )
      : null
    const rawRemote =
      input.remoteUrl?.trim() ||
      (mainRepoRoot
        ? await (input.resolveGitOriginUrl ?? defaultResolveGitOriginUrl)(mainRepoRoot)
        : null)
    const normalizedRemote = rawRemote ? normalizeRemoteOriginUrl(rawRemote) : null

    const matched = findMatchingIndexedScope(entries, {
      repoId: input.repoId,
      mainRepoRoot,
      normalizedRemote
    })
    if (matched) {
      return matched
    }

    const repoSlug = normalizeScopeSlug(
      input.repoName ?? (mainRepoRoot ? basename(mainRepoRoot) : null) ?? input.repoId ?? 'repo'
    )
    const hashInput =
      normalizedRemote ??
      (mainRepoRoot ? comparablePath(mainRepoRoot) : (input.repoId?.trim() ?? repoSlug))
    if (!mainRepoRoot && !normalizedRemote && input.repoId) {
      return repoSlug.startsWith('repo-') ? repoSlug : `repo-${repoSlug}`
    }
    const base = repoSlug.startsWith('repo-') ? repoSlug : `repo-${repoSlug}`
    return `${base}-${shortSha1(hashInput)}`
  }

  if (input.projectId && input.projectId.trim().length > 0) {
    const projectId = input.projectId.trim()
    const matched = findMatchingIndexedScope(entries, { projectId })
    if (matched) {
      return matched
    }
    const slug = normalizeScopeSlug(projectId)
    return slug.startsWith('proj-') ? slug : `proj-${slug}`
  }

  return 'shared'
}
