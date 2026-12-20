import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_SET_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'set'],
  summary:
    'Set an existing bot’s display name, picture, primary bot status, or default agent, model, or reasoning effort for future chats and automations',
  usage:
    'orca bot set [--bot <name-or-id>] [--name <new-name>] [--agent <agent>] [--model <id|default>] [--effort <level|default>] [--avatar <path-to-png>] [--primary | --clear-primary] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'bot',
    'name',
    'agent',
    'model',
    'effort',
    'avatar',
    'primary',
    'clear-primary'
  ],
  booleanFlags: ['primary', 'clear-primary'],
  notes: [
    'Pass --name, --avatar, --agent, --model, --effort, --primary, --clear-primary, or a combination. A choice you leave out keeps its current value unless --agent switches to another agent (which clears the old agent’s model and options) or --model switches to a model that does not support the saved effort (which clears that effort).',
    '--name trims leading and trailing whitespace, allows up to 64 characters (Unicode supported, no newlines or control characters), rejects names already used by another bot (case-insensitive), and is a no-op when the trimmed name is unchanged.',
    'Pass --model default to reset the saved model and options back to defaults (applying any --effort passed in the same call), or --effort default to clear only the saved effort.',
    'The bot’s host validates the target agent, model, and effort before saving. Use `orca agent models --agent <agent>` to list valid model IDs.',
    'Changes the bot’s default agent, model, or reasoning effort for future chats and automations. On hosts that sync bot settings to open chats, chats using the bot’s defaults also switch on their next turn.',
    '--avatar takes a square PNG file (512 to 2000 px, at most 572 KB) and sets it as the bot’s picture on its host.',
    'Pass --bot <name-or-id> --primary to make that bot the primary default bot, or --clear-primary (with or without --bot) to clear the primary bot.'
  ]
}
