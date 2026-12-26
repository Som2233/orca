import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_SET_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'set'],
  summary:
    'Set an existing bot’s primary bot status, or default agent, model, or reasoning effort for future chats and automations',
  usage:
    'orca bot set [--bot <name>] [--agent <agent>] [--model <id|default>] [--effort <level|default>] [--primary | --clear-primary] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'agent', 'model', 'effort', 'primary', 'clear-primary'],
  booleanFlags: ['primary', 'clear-primary'],
  notes: [
    'Pass --agent, --model, --effort, --primary, --clear-primary, or a combination. A choice you leave out keeps its current value unless --agent switches to another agent (which clears the old agent’s model and options) or --model switches to a model that does not support the saved effort (which clears that effort).',
    'Pass --model default to reset the saved model and options back to defaults (applying any --effort passed in the same call), or --effort default to clear only the saved effort.',
    'The bot’s host validates the target agent, model, and effort before saving. Use `orca agent models --agent <agent>` to list valid model IDs.',
    'Changes the bot’s default agent, model, or reasoning effort for future chats and automations. On hosts that sync bot settings to open chats, chats using the bot’s defaults also switch on their next turn.',
    'Pass --bot <name> --primary to make that bot the primary default bot, or --clear-primary (with or without --bot) to clear the primary bot.'
  ]
}
