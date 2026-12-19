import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const GROUP_SELECTOR_NOTE =
  'Pass <group> positionally or via --group <group> (not both). Selectors match by exact group id or exact group name.'

const MEMBER_SELECTOR_NOTE =
  'Repeat --member <bot> for multiple bots; each selector matches by exact bot id or exact bot name and duplicates are deduplicated.'

export const BOT_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'group', 'list'],
    summary: 'List bot groups with each group id, name, and member summary',
    usage: 'orca bot group list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Lists bot groups stored on the target Orca host. Exits 0 with an empty list when no bot groups exist.'
    ]
  },
  {
    path: ['bot', 'group', 'show'],
    summary: 'Show detailed information and members for one bot group',
    usage: 'orca bot group show <group> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group'],
    positionalArgs: ['group'],
    notes: [GROUP_SELECTOR_NOTE],
    examples: ['orca bot group show alpha-team', 'orca bot group show --group alpha-team --json']
  },
  {
    path: ['bot', 'group', 'create'],
    summary: 'Create a bot group with two or more local member bots',
    usage:
      'orca bot group create --name <name> --member <bot> --member <bot> [--member <bot>]... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'member'],
    repeatableFlags: ['member'],
    notes: [
      'Requires a unique group name (1-64 characters, no control characters) and at least 2 distinct local member bots (up to 32).',
      MEMBER_SELECTOR_NOTE,
      'Validates the group name and all members atomically before creating the group.'
    ],
    examples: ['orca bot group create --name "Release Squad" --member alpha-bot --member beta-bot']
  },
  {
    path: ['bot', 'group', 'add'],
    summary: 'Add one or more local member bots to an existing bot group',
    usage: 'orca bot group add <group> --member <bot> [--member <bot>]... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'member'],
    repeatableFlags: ['member'],
    positionalArgs: ['group'],
    notes: [
      GROUP_SELECTOR_NOTE,
      MEMBER_SELECTOR_NOTE,
      'Validates all targets atomically before updating. Bots already in the group are reported idempotently in alreadyMembers.'
    ],
    examples: ['orca bot group add "Release Squad" --member gamma-bot']
  },
  {
    path: ['bot', 'group', 'remove'],
    summary: 'Remove one or more local member bots from an existing bot group',
    usage: 'orca bot group remove <group> --member <bot> [--member <bot>]... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'member'],
    repeatableFlags: ['member'],
    positionalArgs: ['group'],
    notes: [
      GROUP_SELECTOR_NOTE,
      MEMBER_SELECTOR_NOTE,
      'Rejects bots that are not currently members and requires keeping at least 1 local member bot in the group.'
    ],
    examples: ['orca bot group remove "Release Squad" --member gamma-bot']
  }
]
