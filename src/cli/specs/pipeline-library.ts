import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const PIPELINE_LIBRARY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pipeline', 'list'],
    summary: 'List staging drafts, active pipelines, disabled pipelines, and active token budget',
    usage: 'orca pipeline list [--query <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query']
  },
  {
    path: ['pipeline', 'draft'],
    summary: 'Create a new pipeline draft in the isolated staging directory',
    usage:
      'orca pipeline draft --name <title> --body <markdown> [--slug <slug>] [--description <text>] [--scope <scope>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'body', 'slug', 'description', 'scope']
  },
  {
    path: ['pipeline', 'approve'],
    summary: 'Approve a staging draft into the active or disabled pipeline library',
    usage: 'orca pipeline approve <slug> [--disabled] [--scope <scope>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'slug', 'disabled', 'scope'],
    booleanFlags: ['disabled'],
    positionalArgs: ['slug']
  },
  {
    path: ['pipeline', 'discard'],
    summary: 'Discard a pending pipeline draft from staging',
    usage: 'orca pipeline discard <slug> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'slug'],
    positionalArgs: ['slug']
  },
  {
    path: ['pipeline', 'enable'],
    summary: 'Move a disabled pipeline back into the active library',
    usage: 'orca pipeline enable <slug> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'slug'],
    positionalArgs: ['slug']
  },
  {
    path: ['pipeline', 'disable'],
    summary: 'Move an active pipeline into the isolated disabled directory (0 context tokens)',
    usage: 'orca pipeline disable <slug> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'slug'],
    positionalArgs: ['slug']
  },
  {
    path: ['pipeline', 'delete'],
    summary: 'Delete an active or disabled pipeline from the library',
    usage: 'orca pipeline delete <slug> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'slug'],
    positionalArgs: ['slug']
  },
  {
    path: ['pipeline', 'render'],
    summary: 'Render an executable launch prompt by filling pipeline parameter slots',
    usage: 'orca pipeline render <slug> [--param key=value ...] [--no-record] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'slug', 'param', 'no-record'],
    booleanFlags: ['no-record'],
    repeatableFlags: ['param'],
    positionalArgs: ['slug']
  }
]
