import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const BOT_CAPABILITIES_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'cli', 'registry', 'list'],
    summary: 'List local CLI tools registered in this host’s CLI registry',
    usage: 'orca bot cli registry list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Reads <userData>/cli-registry.json. Register a CLI here before authorizing it for individual bots.'
    ]
  },
  {
    path: ['bot', 'cli', 'registry', 'add'],
    summary: 'Add or update a local CLI tool in this host’s CLI registry',
    usage:
      'orca bot cli registry add <command> [--label <text>] [--description <text>] [--version-args <arg>]... [--docs-url <url>] [--touches-external-content] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'command',
      'label',
      'description',
      'version-args',
      'docs-url',
      'touches-external-content'
    ],
    positionalArgs: ['command'],
    repeatableFlags: ['version-args'],
    booleanFlags: ['touches-external-content'],
    notes: [
      'Command names must match ^[A-Za-z0-9][A-Za-z0-9._-]*$.',
      'Pass --version-args=--version or repeat --version-args for multi-token version probes (default: --version).',
      'Pass --touches-external-content for external browser or web-scraping CLIs so the host marks calling sessions tainted_external.'
    ]
  },
  {
    path: ['bot', 'cli', 'registry', 'rm'],
    summary: 'Remove a local CLI tool from this host’s CLI registry',
    usage: 'orca bot cli registry rm <command> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'command'],
    positionalArgs: ['command']
  },
  {
    path: ['bot', 'cli', 'list'],
    summary: 'List local CLI tools authorized for a bot and their PATH availability',
    usage: 'orca bot cli list [--bot <name>] [--refresh] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'refresh'],
    booleanFlags: ['refresh']
  },
  {
    path: ['bot', 'cli', 'add'],
    summary: 'Authorize a registered local CLI tool for a bot',
    usage: 'orca bot cli add <command> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'command', 'bot'],
    positionalArgs: ['command'],
    notes: [
      'The command must exist in the host CLI registry (`orca bot cli registry add <command>`).'
    ]
  },
  {
    path: ['bot', 'cli', 'rm'],
    summary: 'Revoke a bot’s authorization for a local CLI tool',
    usage: 'orca bot cli rm <command> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'command', 'bot'],
    positionalArgs: ['command']
  },
  {
    path: ['bot', 'skills', 'vault', 'list'],
    summary: 'List reusable skills stored in this host’s skill vault',
    usage: 'orca bot skills vault list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Reads <userData>/skill-vault/<skillId>/SKILL.md without injecting them globally.']
  },
  {
    path: ['bot', 'skills', 'list'],
    summary: 'List skills active for a bot (mounted on demand and passively inherited)',
    usage: 'orca bot skills list [--bot <name>] [--all] [--refresh] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'all', 'refresh'],
    booleanFlags: ['all', 'refresh'],
    notes: ['Pass --all to include Orca bundled and agent runtime built-in skills.']
  },
  {
    path: ['bot', 'skills', 'add'],
    summary: 'Mount a skill from the host skill vault into a bot’s own skills folder',
    usage: 'orca bot skills add <skill> [--bot <name>] [--summary <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'skill', 'bot', 'summary'],
    positionalArgs: ['skill'],
    notes: ['Pass --summary to also store a panel-only short summary without editing SKILL.md.']
  },
  {
    path: ['bot', 'skills', 'rm'],
    summary: 'Unmount a skill from a bot’s own skills folder (preserves the skill vault)',
    usage: 'orca bot skills rm <skill> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'skill', 'bot'],
    positionalArgs: ['skill']
  },
  {
    path: ['bot', 'skills', 'summary', 'list'],
    summary: 'List panel-only short summaries configured for skills on this host',
    usage: 'orca bot skills summary list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Reads <userData>/skill-summaries.json. Panel-only summaries never modify SKILL.md.']
  },
  {
    path: ['bot', 'skills', 'summary', 'set'],
    summary: 'Set a panel-only short summary for a skill (never modifies SKILL.md)',
    usage: 'orca bot skills summary set <skill> <summary> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'skill', 'summary'],
    positionalArgs: ['skill', 'summary'],
    notes: [
      'Matches normalized skill ID first, then falls back to normalized skill name (max 200 chars).'
    ]
  },
  {
    path: ['bot', 'skills', 'summary', 'rm'],
    summary: 'Remove a panel-only short summary for a skill',
    usage: 'orca bot skills summary rm <skill> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'skill'],
    positionalArgs: ['skill']
  },
  {
    path: ['bot', 'capabilities', 'show'],
    summary: 'Show the SQLite-backed 4D capability bundle and pending draft for a bot',
    usage: 'orca bot capabilities show [<bot>] [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    positionalArgs: ['bot'],
    notes: [
      'Reads active and pending draft capability bundle state from SQLite authority rather than mutable bot-home JSON files.'
    ]
  },
  {
    path: ['bot', 'capabilities', 'propose'],
    summary: 'Submit a 4D capability bundle draft for owner desktop or phone approval',
    usage: 'orca bot capabilities propose [<bot>] --bundle-file <path> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'bundle-file'],
    positionalArgs: ['bot'],
    notes: [
      'Always creates a pending_owner_approval entry in security_approval_requests; local CLI never activates capability bundles directly.'
    ]
  }
]
