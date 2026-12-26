import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_SET_AVATAR_RIG_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'set-avatar-rig'],
  summary: 'Install or clear a layered dynamic avatar rig for a bot',
  usage: 'orca bot set-avatar-rig --bot <name|id> (--dir <local-rig-dir> | --clear) [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'dir', 'clear'],
  booleanFlags: ['clear'],
  notes: [
    'Validates <local-rig-dir>/rig.json (Avatar Rig Contract v1.0–v1.2) and all referenced PNG layers, copies them into the bot’s avatar-rig folder, and refreshes the UI.',
    'Pass --clear to remove the bot’s avatar-rig folder and fall back to its static picture or mascot.'
  ],
  examples: [
    'orca bot set-avatar-rig --bot planner --dir ./my-avatar-rig',
    'orca bot set-avatar-rig --bot planner --clear'
  ]
}
