import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const MEMORY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['memory', 'show'],
    summary: 'Show SCOPE.md, shared/index.md, or a bounded wiki/shared memory page',
    usage: 'orca memory show --scope <scopeKey|shared> [--page <relative-path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'scope', 'page'],
    notes: [
      'Falls back transparently from scopes/<scopeKey>/SCOPE.md to legacy projects/<repoKey>/PROJECT.md.',
      'Rejects path traversal and archive/ paths.'
    ]
  },
  {
    path: ['memory', 'search'],
    summary: 'Search within a scope’s SCOPE.md + wiki/ and/or shared SOP Wiki pages',
    usage:
      'orca memory search <query> --scope <scopeKey|shared> [--no-shared] [--max-matches <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query', 'scope', 'no-shared', 'max-matches'],
    positionalArgs: ['query'],
    booleanFlags: ['no-shared'],
    notes: [
      'Bounded to SCOPE.md, wiki/*.md, and shared/{index.md,workflows,pitfalls,patterns}; never scans archive/ or unrelated scopes.'
    ]
  },
  {
    path: ['memory', 'note'],
    summary: 'Submit an atomic inbox note into three-domain memory (host stamps trust and source)',
    usage:
      'orca memory note --scope <scopeKey|shared> --kind <convention|pitfall|decision|preference|workflow-candidate> (--body <text> | --body-file <path>) [--trust <internal|external>] [--pinned] [--expires <YYYY-MM-DD>] [--role <role>]... [--source <ref>]... [--dispatch <id>] [--ask <id>] [--run <id>] [--item <n>] [--actor <slug>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'scope',
      'kind',
      'body',
      'body-file',
      'trust',
      'pinned',
      'expires',
      'role',
      'source',
      'dispatch',
      'ask',
      'run',
      'item',
      'actor'
    ],
    repeatableFlags: ['role', 'source'],
    booleanFlags: ['pinned'],
    notes: [
      'Single online write entry: writes one atomic file (<= 60 lines) into inbox/ and rejects secret-like content.',
      'Sessions marked tainted_external in SQLite are unconditionally stamped trust: external.'
    ]
  },
  {
    path: ['memory', 'status'],
    summary: 'Report three-domain memory capacity watermarks, inbox counts, and Dreamer state',
    usage: 'orca memory status [--scope <scopeKey|shared>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'scope']
  }
]
