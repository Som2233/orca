// Real workspace git diff and changed-file extraction for Step 1 probes and blind verifier bundles (SRC-15/B-01).
import { execFile as nodeExecFile } from 'node:child_process'
import * as fsp from 'node:fs/promises'
import { join, resolve } from 'node:path'

const MAX_DIFF_BUFFER_BYTES = 2 * 1024 * 1024
const MAX_UNTRACKED_DIFF_FILES = 20

function runGitDiffCapture(repoPath: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolvePromise) => {
    nodeExecFile(
      'git',
      ['-C', repoPath, ...args],
      { shell: false, timeout: 10_000, maxBuffer: MAX_DIFF_BUFFER_BYTES, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolvePromise(null)
          return
        }
        resolvePromise(String(stdout ?? ''))
      }
    )
  })
}

export function parseMountedWorktreeRepoPaths(mountedResourcesJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (typeof parsed !== 'object' || parsed === null || !('worktreeRepos' in parsed)) {
      return []
    }
    return Array.isArray(parsed.worktreeRepos)
      ? parsed.worktreeRepos.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
        )
      : []
  } catch {
    return []
  }
}

export async function resolveLiveWorktreeCheck(
  mountedResourcesJson: string
): Promise<{ changedFilePaths: string[] } | undefined> {
  const worktreeRepos = parseMountedWorktreeRepoPaths(mountedResourcesJson)
  if (worktreeRepos.length === 0) {
    return undefined
  }
  const changedFilePaths: string[] = []
  for (const repoPath of worktreeRepos) {
    const stat = await fsp.stat(repoPath).catch(() => null)
    if (!stat?.isDirectory()) {
      continue
    }
    const status = await runGitDiffCapture(repoPath, ['status', '--porcelain'])
    if (!status) {
      continue
    }
    const files = status
      .split(/\r?\n/)
      .map((line) => line.slice(3).trim())
      .filter(Boolean)
      .map((rel) => resolve(repoPath, rel))
    changedFilePaths.push(...files)
  }
  return { changedFilePaths }
}

async function collectRepoObjectiveDiff(repoPath: string): Promise<string | null> {
  const stat = await fsp.stat(repoPath).catch(() => null)
  if (!stat?.isDirectory()) {
    return null
  }
  const sections: string[] = []
  const headDiff = await runGitDiffCapture(repoPath, ['diff', '--no-ext-diff', 'HEAD'])
  if (headDiff && headDiff.trim().length > 0) {
    sections.push(headDiff.trimEnd())
  } else {
    const [unstaged, staged] = await Promise.all([
      runGitDiffCapture(repoPath, ['diff', '--no-ext-diff']),
      runGitDiffCapture(repoPath, ['diff', '--cached', '--no-ext-diff'])
    ])
    if (staged && staged.trim().length > 0) {
      sections.push(staged.trimEnd())
    }
    if (unstaged && unstaged.trim().length > 0) {
      sections.push(unstaged.trimEnd())
    }
  }
  const status = await runGitDiffCapture(repoPath, ['status', '--porcelain'])
  if (status) {
    const untracked = status
      .split(/\r?\n/)
      .filter((line) => line.startsWith('?? '))
      .map((line) => line.slice(3).trim())
      .filter(Boolean)
      .slice(0, MAX_UNTRACKED_DIFF_FILES)
    if (untracked.length > 0) {
      const untrackedLines: string[] = ['### Untracked files']
      for (const relPath of untracked) {
        const fileStat = await fsp.stat(join(repoPath, relPath)).catch(() => null)
        untrackedLines.push(`+ ${relPath}${fileStat ? ` (${fileStat.size} bytes)` : ''}`)
      }
      sections.push(untrackedLines.join('\n'))
    }
  }
  return sections.length > 0 ? `### Workspace Diff: ${repoPath}\n${sections.join('\n\n')}` : null
}

/** Derives real workspace objective diffs from mounted worktree repos and worktreeCheck output. */
export async function resolveLiveObjectiveDiff(
  mountedResourcesJson: string,
  worktreeCheck?: { changedFilePaths: readonly string[] }
): Promise<string | undefined> {
  const sections: string[] = []
  for (const repoPath of parseMountedWorktreeRepoPaths(mountedResourcesJson)) {
    const repoDiff = await collectRepoObjectiveDiff(repoPath)
    if (repoDiff) {
      sections.push(repoDiff)
    }
  }
  if (sections.length === 0 && worktreeCheck && worktreeCheck.changedFilePaths.length > 0) {
    sections.push(
      ['### Changed workspace files', ...worktreeCheck.changedFilePaths.map((p) => `- ${p}`)].join(
        '\n'
      )
    )
  }
  return sections.length > 0 ? sections.join('\n\n') : undefined
}
