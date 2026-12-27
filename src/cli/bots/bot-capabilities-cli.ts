import type {
  BotCapabilitiesCliListResult,
  BotCapabilitiesSkillsResult,
  BotCapabilitiesVaultListResult,
  CliRegistryEntry,
  CliRegistryFile,
  SkillSummariesFile
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { callBots, findBot } from './bot'
import { BOT_CAPABILITIES_BUNDLE_HANDLERS } from './bot-capabilities-bundle-cli'

async function botTarget(context: Pick<HandlerContext, 'flags' | 'client'>) {
  const selector = getPresentStringFlag(context.flags, 'bot')
  return {
    ...callerChat(),
    ...(selector ? { botId: (await findBot(context.client, selector)).id } : {})
  }
}

function parseVersionArgsFlag(flags: Map<string, string | boolean>): string[] | undefined {
  const repeated = getPresentNonBlankRepeatedStringFlag(flags, 'version-args')
  if (repeated.length === 0) {
    return undefined
  }
  const tokens = repeated.flatMap((value) =>
    value
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0)
  )
  return tokens.length > 0 ? tokens : undefined
}

export function formatCliRegistryList(file: CliRegistryFile): string {
  if (file.entries.length === 0) {
    return 'No CLI tools registered yet.'
  }
  return file.entries
    .map((entry) => {
      const label = entry.label && entry.label !== entry.command ? ` (${entry.label})` : ''
      const desc = entry.description ? `  ${entry.description}` : ''
      return `${entry.command}${label}${desc}`
    })
    .join('\n')
}

export function formatBotCliList(result: BotCapabilitiesCliListResult): string {
  if (result.entries.length === 0) {
    return 'No local CLI tools authorized for this bot.'
  }
  return result.entries
    .map((entry) => {
      const status = entry.present ? 'present' : 'missing'
      const location = entry.resolvedPath ? `  ${entry.resolvedPath}` : ''
      const note = entry.registered ? '' : '  [unregistered]'
      return `${entry.command}  [${status}]${location}${note}`
    })
    .join('\n')
}

export function formatVaultSkillsList(result: BotCapabilitiesVaultListResult): string {
  if (result.skills.length === 0) {
    return `No skills in vault (${result.vaultDir}).`
  }
  return result.skills
    .map((skill) => {
      const desc = skill.description ? `  ${skill.description}` : ''
      return `${skill.id}${desc}`
    })
    .join('\n')
}

export function formatBotSkillsList(
  result: BotCapabilitiesSkillsResult,
  includeBuiltins: boolean
): string {
  const rows = includeBuiltins ? [...result.skills, ...result.builtins] : result.skills
  if (rows.length === 0) {
    return result.builtinCount > 0 && !includeBuiltins
      ? `No extended or mounted skills (${result.builtinCount} built-in hidden; pass --all to view).`
      : 'No skills active for this bot.'
  }
  const lines = rows.map((skill) => {
    const tag =
      skill.source === 'bot-mounted'
        ? 'mounted'
        : skill.source === 'global-passive'
          ? 'global-passive'
          : 'builtin'
    return `${skill.name}  [${tag}]  ${skill.displayPath}`
  })
  if (!includeBuiltins && result.builtinCount > 0) {
    lines.push(`(${result.builtinCount} built-in hidden; pass --all to view)`)
  }
  return lines.join('\n')
}

export function formatSkillSummariesList(file: SkillSummariesFile): string {
  const keys = Object.keys(file.summaries).sort((a, b) => a.localeCompare(b))
  if (keys.length === 0) {
    return 'No custom skill summaries configured yet.'
  }
  return keys.map((key) => `${key}  ${file.summaries[key]}`).join('\n')
}

export const BOT_CAPABILITIES_HANDLERS: Record<string, CommandHandler> = {
  'bot cli registry list': async ({ client, json }) => {
    const result = await callBots<CliRegistryFile>(client, 'bots.capabilities.cliRegistry.list', {})
    printResult(result, json, formatCliRegistryList)
  },
  'bot cli registry add': async ({ flags, client, json }) => {
    const command = getRequiredStringFlag(flags, 'command')
    const label = getPresentNonBlankStringFlag(flags, 'label')
    const description = getPresentStringFlag(flags, 'description')
    const versionArgs = parseVersionArgsFlag(flags)
    const docsUrl = getPresentNonBlankStringFlag(flags, 'docs-url')
    const touchesExternalContent = flags.has('touches-external-content')
    const result = await callBots<{ entry: CliRegistryEntry }>(
      client,
      'bots.capabilities.cliRegistry.add',
      {
        command,
        ...(label ? { label } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(versionArgs ? { versionArgs } : {}),
        ...(docsUrl ? { docsUrl } : {}),
        ...(touchesExternalContent ? { touchesExternalContent: true } : {})
      }
    )
    printResult(result, json, ({ entry }) => `Registered CLI tool ${entry.command}.`)
  },
  'bot cli registry rm': async ({ flags, client, json }) => {
    const command = getRequiredStringFlag(flags, 'command')
    const result = await callBots<{ removed: boolean; command: string }>(
      client,
      'bots.capabilities.cliRegistry.remove',
      { command }
    )
    printResult(result, json, ({ removed, command: name }) =>
      removed ? `Removed CLI tool ${name} from registry.` : `CLI tool ${name} was not in registry.`
    )
  },
  'bot cli list': async ({ flags, client, json }) => {
    const result = await callBots<BotCapabilitiesCliListResult>(
      client,
      'bots.capabilities.cli.list',
      {
        ...(await botTarget({ flags, client })),
        ...(flags.has('refresh') ? { refresh: true } : {})
      }
    )
    printResult(result, json, formatBotCliList)
  },
  'bot cli add': async ({ flags, client, json }) => {
    const command = getRequiredStringFlag(flags, 'command')
    const result = await callBots<{ command: string; added: boolean }>(
      client,
      'bots.capabilities.cli.add',
      {
        ...(await botTarget({ flags, client })),
        command
      }
    )
    printResult(result, json, ({ command: name, added }) =>
      added ? `Authorized ${name} for this bot.` : `${name} is already authorized for this bot.`
    )
  },
  'bot cli rm': async ({ flags, client, json }) => {
    const command = getRequiredStringFlag(flags, 'command')
    const result = await callBots<{ command: string; removed: boolean }>(
      client,
      'bots.capabilities.cli.remove',
      {
        ...(await botTarget({ flags, client })),
        command
      }
    )
    printResult(result, json, ({ command: name, removed }) =>
      removed ? `Revoked ${name} from this bot.` : `${name} was not authorized for this bot.`
    )
  },
  'bot skills vault list': async ({ client, json }) => {
    const result = await callBots<BotCapabilitiesVaultListResult>(
      client,
      'bots.capabilities.skills.vaultList',
      {}
    )
    printResult(result, json, formatVaultSkillsList)
  },
  'bot skills list': async ({ flags, client, json }) => {
    const includeBuiltins = flags.has('all')
    const result = await callBots<BotCapabilitiesSkillsResult>(
      client,
      'bots.capabilities.skills.list',
      {
        ...(await botTarget({ flags, client })),
        ...(includeBuiltins ? { includeBuiltins: true } : {}),
        ...(flags.has('refresh') ? { refresh: true } : {})
      }
    )
    printResult(result, json, (value) => formatBotSkillsList(value, includeBuiltins))
  },
  'bot skills add': async ({ flags, client, json }) => {
    const skillId = getRequiredStringFlag(flags, 'skill')
    const summary = getPresentStringFlag(flags, 'summary')
    const result = await callBots<{ skillId: string; targetPath: string; summary?: string }>(
      client,
      'bots.capabilities.skills.mount',
      {
        ...(await botTarget({ flags, client })),
        skillId,
        ...(summary !== undefined ? { summary } : {})
      }
    )
    printResult(result, json, ({ skillId: id, summary: savedSummary }) =>
      savedSummary
        ? `Mounted skill ${id} to this bot (short summary saved).`
        : `Mounted skill ${id} to this bot.`
    )
  },
  'bot skills rm': async ({ flags, client, json }) => {
    const skillId = getRequiredStringFlag(flags, 'skill')
    const result = await callBots<{ skillId: string; removed: boolean }>(
      client,
      'bots.capabilities.skills.unmount',
      {
        ...(await botTarget({ flags, client })),
        skillId
      }
    )
    printResult(result, json, ({ skillId: id, removed }) =>
      removed
        ? `Unmounted skill ${id} from this bot (vault source preserved).`
        : `Skill ${id} was not mounted on this bot.`
    )
  },
  'bot skills summary list': async ({ client, json }) => {
    const result = await callBots<SkillSummariesFile>(
      client,
      'bots.capabilities.skills.listSummaries',
      {}
    )
    printResult(result, json, formatSkillSummariesList)
  },
  'bot skills summary set': async ({ flags, client, json }) => {
    const key = getRequiredStringFlag(flags, 'skill')
    const summary = getRequiredStringFlag(flags, 'summary')
    const result = await callBots<{ key: string; summary: string }>(
      client,
      'bots.capabilities.skills.setSummary',
      { ...callerChat(), key, summary }
    )
    printResult(result, json, ({ key: savedKey }) => `Saved short summary for ${savedKey}.`)
  },
  'bot skills summary rm': async ({ flags, client, json }) => {
    const key = getRequiredStringFlag(flags, 'skill')
    const result = await callBots<{ key: string; removed: boolean }>(
      client,
      'bots.capabilities.skills.removeSummary',
      { ...callerChat(), key }
    )
    printResult(result, json, ({ key: removedKey, removed }) =>
      removed
        ? `Removed short summary for ${removedKey}.`
        : `No short summary was set for ${removedKey}.`
    )
  },
  ...BOT_CAPABILITIES_BUNDLE_HANDLERS
}
