import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import type { CommandHandler } from '../dispatch/dispatch'
import { HANDLER_GROUPS } from '../dispatch/handler-group-manifest'
import { MEMORY_COMMAND_SPECS } from '../specs/memory'
import { MEMORY_HANDLERS } from './memory-cli'

function parseWithSpec(argv: string[]) {
  const parsed = parseArgs(argv, undefined, MEMORY_COMMAND_SPECS)
  const spec = MEMORY_COMMAND_SPECS.find(
    (candidate) =>
      candidate.path.length <= parsed.commandPath.length &&
      candidate.path.every((segment, index) => segment === parsed.commandPath[index])
  )
  if (spec?.positionalArgs) {
    const rest = parsed.commandPath.slice(spec.path.length)
    spec.positionalArgs.forEach((argName, index) => {
      if (rest[index] !== undefined && !parsed.flags.has(argName)) {
        parsed.flags.set(argName, rest[index])
      }
    })
  }
  return { parsed, spec }
}

describe('Three-domain memory CLI specs & handlers (SRC-31)', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('registers memory handler group keys in HANDLER_GROUPS', () => {
    const memoryGroup = HANDLER_GROUPS.find((group) => group.name === 'memory')
    expect(memoryGroup?.keys).toEqual([
      'memory show',
      'memory search',
      'memory note',
      'memory status'
    ])
  })

  it('parses and dispatches orca memory show/search/note/status with --json support', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const rawClient = {
      call: async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
        calls.push({ method, params: params ?? {} })
        let response: unknown
        if (method === 'memory.show') {
          response = {
            scope: 'repo-demo',
            resolvedPath: '/memory/scopes/repo-demo/SCOPE.md',
            relativePath: 'scopes/repo-demo/SCOPE.md',
            legacyFallback: false,
            exists: true,
            content: '# Demo',
            lineCount: 1
          }
        } else if (method === 'memory.search') {
          response = {
            scope: 'repo-demo',
            query: 'redline',
            matches: [
              {
                scope: 'repo-demo',
                relativePath: 'scopes/repo-demo/SCOPE.md',
                line: 2,
                text: '- [pinned] redline'
              }
            ],
            scannedFiles: 2,
            truncated: false
          }
        } else if (method === 'memory.note') {
          response = {
            scope: 'repo-demo',
            notePath: '/memory/scopes/repo-demo/notes/inbox/note-1.md',
            relativePath: 'scopes/repo-demo/notes/inbox/note-1.md',
            trust: 'external',
            taintedOverride: true,
            source: ['dispatch:ctx_1'],
            pinned: true,
            lineCount: 8
          }
        } else {
          response = {
            scope: 'repo-demo',
            memoryRoot: '/memory',
            limits: { SCOPE_INDEX_MAX_LINES: 150 },
            scopeIndex: {
              exists: true,
              legacyFallback: false,
              lines: 10,
              maxLines: 150,
              overLimit: false
            },
            scopeWiki: { pages: 2, maxPages: 20, overLimit: false },
            sharedIndex: { exists: true, lines: 5, maxLines: 30, overLimit: false },
            inbox: { scopeNotes: 1, sharedNotes: 0, pinnedNotes: 1 },
            lastDreamAt: null,
            dreamerLock: { present: false, pid: null, startedAt: null, heartbeat: null }
          }
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub maps each RPC method name to its matching contract response shape.
        return response as T
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double implements only client.call invoked by MEMORY_HANDLERS.
    const client = rawClient as unknown as Parameters<CommandHandler>[0]['client']

    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const dir = await fsp.mkdtemp(join(tmpdir(), 'orca-mem-cli-'))
    tempDirs.push(dir)
    const noteBodyPath = join(dir, 'note.md')
    await fsp.writeFile(noteBodyPath, 'Always run focused checks first.', 'utf8')

    const showResult = parseWithSpec([
      'memory',
      'show',
      '--scope',
      'repo-demo',
      '--page',
      'wiki/build',
      '--json'
    ])
    expect(showResult.spec?.path.join(' ')).toBe('memory show')
    await MEMORY_HANDLERS['memory show']({
      flags: showResult.parsed.flags,
      client,
      cwd: dir,
      json: true
    })

    const searchResult = parseWithSpec([
      'memory',
      'search',
      'redline',
      '--scope',
      'repo-demo',
      '--no-shared',
      '--json'
    ])
    expect(searchResult.spec?.path.join(' ')).toBe('memory search')
    await MEMORY_HANDLERS['memory search']({
      flags: searchResult.parsed.flags,
      client,
      cwd: dir,
      json: true
    })

    const noteResult = parseWithSpec([
      'memory',
      'note',
      '--scope',
      'repo-demo',
      '--kind',
      'pitfall',
      '--body-file',
      noteBodyPath,
      '--trust',
      'internal',
      '--pinned',
      '--dispatch',
      'ctx_1',
      '--json'
    ])
    expect(noteResult.spec?.path.join(' ')).toBe('memory note')
    await MEMORY_HANDLERS['memory note']({
      flags: noteResult.parsed.flags,
      client,
      cwd: dir,
      json: true
    })

    const statusResult = parseWithSpec(['memory', 'status', '--scope', 'repo-demo', '--json'])
    expect(statusResult.spec?.path.join(' ')).toBe('memory status')
    await MEMORY_HANDLERS['memory status']({
      flags: statusResult.parsed.flags,
      client,
      cwd: dir,
      json: true
    })

    expect(calls.map((c) => c.method)).toEqual([
      'memory.show',
      'memory.search',
      'memory.note',
      'memory.status'
    ])
    expect(calls[1].params).toMatchObject({
      scope: 'repo-demo',
      query: 'redline',
      includeShared: false
    })
    expect(calls[2].params).toMatchObject({
      scope: 'repo-demo',
      kind: 'pitfall',
      body: 'Always run focused checks first.',
      trust: 'internal',
      pinned: true,
      dispatchId: 'ctx_1'
    })
  })
})
