import type {
  BotCapabilitiesCliListResult,
  BotCapabilitiesCliProbeResult,
  BotCapabilityCliEntry
} from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import {
  BotCapabilitiesCliListParams,
  BotCapabilitiesCliMutateParams,
  BotCapabilitiesCliProbeParams,
  BotCapabilitiesCliRegistryAddParams,
  BotCapabilitiesCliRegistryListParams,
  BotCapabilitiesCliRegistryRemoveParams,
  BotCapabilitiesSkillsDetailParams,
  BotCapabilitiesSkillsListParams,
  BotCapabilitiesSkillsMountParams,
  BotCapabilitiesSkillsUnmountParams,
  BotCapabilitiesSkillsVaultListParams
} from '../../../../../shared/rpc-contract/bot-capabilities-params'
import { botHomeFolder } from '../../../../bots/bot-home'
import {
  addBotCliAuthorization,
  readBotCliAllowlist,
  removeBotCliAuthorization
} from '../../../../cli-tools/bot-cli-allowlist-store'
import {
  addCliRegistryEntry,
  effectiveVersionArgs,
  readCliRegistry,
  removeCliRegistryEntry
} from '../../../../cli-tools/cli-registry-store'
import {
  getCachedCliVersionProbe,
  invalidateCliProbeCache,
  probeCliPresencePhase1,
  probeCliVersionsPhase2
} from '../../../../cli-tools/cli-tool-probe'
import {
  inspectBotSkills,
  readBotSkillDetail
} from '../../../../bot-capabilities/bot-skills-inspector'
import {
  listVaultSkills,
  mountVaultSkillToBot,
  unmountSkillFromBot
} from '../../../../bot-capabilities/skill-vault-store'
import { defineMethod, InvalidArgumentError, notShared } from '../../core'
import { refuseFromLook, targetBot } from '../bots-tools-target'

async function buildBotCliList(
  botHome: string,
  refresh = false
): Promise<BotCapabilitiesCliListResult> {
  const [allowlist, registry] = await Promise.all([readBotCliAllowlist(botHome), readCliRegistry()])
  const registryByCommand = new Map(registry.entries.map((entry) => [entry.command, entry]))
  const presence = await probeCliPresencePhase1(allowlist.commands, { refresh })

  const entries: BotCapabilityCliEntry[] = allowlist.commands.map((command) => {
    const reg = registryByCommand.get(command)
    const status = presence.get(command)
    const cachedVersion = getCachedCliVersionProbe(command)
    return {
      command,
      label: reg?.label ?? command,
      description: reg?.description ?? '',
      ...(reg?.docsUrl ? { docsUrl: reg.docsUrl } : {}),
      versionArgs: reg ? effectiveVersionArgs(reg) : ['--version'],
      source: 'bot-mounted',
      present: status?.present ?? false,
      resolvedPath: status?.displayPath ?? null,
      version: cachedVersion?.version ?? null,
      versionProbeError: cachedVersion?.error ?? null,
      probedAt: cachedVersion?.probedAt ?? null,
      removable: true,
      registered: reg !== undefined
    }
  })
  return { entries }
}

export const BOT_CAPABILITIES_METHODS = [
  defineMethod({
    name: 'bots.capabilities.cliRegistry.list',
    ...notShared('workspace'),
    params: BotCapabilitiesCliRegistryListParams,
    handler: async () => readCliRegistry()
  }),
  defineMethod({
    name: 'bots.capabilities.cliRegistry.add',
    ...notShared('workspace'),
    params: BotCapabilitiesCliRegistryAddParams,
    handler: async (params) => {
      try {
        const entry = await addCliRegistryEntry(params)
        invalidateCliProbeCache(entry.command)
        return { entry }
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.cliRegistry.remove',
    ...notShared('workspace'),
    params: BotCapabilitiesCliRegistryRemoveParams,
    handler: async (params) => {
      try {
        const result = await removeCliRegistryEntry(params.command)
        invalidateCliProbeCache(result.command)
        return result
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.cli.list',
    ...notShared('workspace'),
    params: BotCapabilitiesCliListParams,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      return buildBotCliList(botHomeFolder(bot), params.refresh === true)
    }
  }),
  defineMethod({
    name: 'bots.capabilities.cli.add',
    ...notShared('workspace'),
    params: BotCapabilitiesCliMutateParams,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      try {
        const result = await addBotCliAuthorization(botHomeFolder(bot), params.command)
        invalidateCliProbeCache(result.command)
        return result
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.cli.remove',
    ...notShared('workspace'),
    params: BotCapabilitiesCliMutateParams,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      try {
        const result = await removeBotCliAuthorization(botHomeFolder(bot), params.command)
        invalidateCliProbeCache(result.command)
        return result
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.cli.probe',
    ...notShared('workspace'),
    params: BotCapabilitiesCliProbeParams,
    handler: async (params, context): Promise<{ results: BotCapabilitiesCliProbeResult[] }> => {
      const bot = targetBot(params, context)
      const [allowlist, registry] = await Promise.all([
        readBotCliAllowlist(botHomeFolder(bot)),
        readCliRegistry()
      ])
      const allowedSet = new Set(allowlist.commands)
      const targetEntries = registry.entries.filter((entry) => {
        if (params.command) {
          return entry.command === params.command && allowedSet.has(entry.command)
        }
        return allowedSet.has(entry.command)
      })
      if (params.command && targetEntries.length === 0) {
        throw new InvalidArgumentError(
          `CLI command "${params.command}" is not registered and authorized for this bot.`
        )
      }
      const results = await probeCliVersionsPhase2(targetEntries, {
        refresh: params.refresh !== false
      })
      return { results }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.skills.vaultList',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsVaultListParams,
    handler: async () => listVaultSkills()
  }),
  defineMethod({
    name: 'bots.capabilities.skills.list',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsListParams,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      const botHome = botHomeFolder(bot)
      const target = { kind: 'native-host' as const, cwd: botHome }
      const providerRootOverrides = await context.runtime.resolveSkillDiscoveryProviderRoots(target)
      return inspectBotSkills({
        bot,
        botHome,
        repos: context.runtime.listRepos(),
        providerRootOverrides,
        includeBuiltins: params.includeBuiltins === true,
        refresh: params.refresh === true
      })
    }
  }),
  defineMethod({
    name: 'bots.capabilities.skills.detail',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsDetailParams,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      const botHome = botHomeFolder(bot)
      const target = { kind: 'native-host' as const, cwd: botHome }
      const providerRootOverrides = await context.runtime.resolveSkillDiscoveryProviderRoots(target)
      try {
        return await readBotSkillDetail({
          bot,
          botHome,
          repos: context.runtime.listRepos(),
          skillId: params.id,
          providerRootOverrides
        })
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.skills.mount',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsMountParams,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      try {
        return await mountVaultSkillToBot({
          botHome: botHomeFolder(bot),
          skillId: params.skillId,
          agent: bot.agent
        })
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.skills.unmount',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsUnmountParams,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      try {
        return await unmountSkillFromBot({
          botHome: botHomeFolder(bot),
          skillId: params.skillId,
          agent: bot.agent
        })
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  })
]
