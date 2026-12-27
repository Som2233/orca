import { errorMessage } from '#shared/errors/error-message'
import type {
  BotCapabilitiesBundleProposeResult,
  BotCapabilitiesBundleShowResult,
  BotCapabilitiesCliListResult,
  BotCapabilitiesCliProbeResult,
  BotCapabilityCliEntry
} from '#shared/bot-capabilities/bot-capabilities-types'
import {
  BotCapabilitiesCliListParams,
  BotCapabilitiesCliMutateParams,
  BotCapabilitiesCliProbeParams,
  BotCapabilitiesCliRegistryAddParams,
  BotCapabilitiesCliRegistryListParams,
  BotCapabilitiesCliRegistryRemoveParams,
  BotCapabilitiesProposeParams,
  BotCapabilitiesShowParams
} from '#shared/rpc-contract/bot-capabilities-params'
import { BotCapabilityBundleStore } from '../../../../bot-capabilities/bot-capability-bundle-store'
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
import { defineMethod, InvalidArgumentError, notShared } from '../../core'
import { refuseFromLook, targetBot } from '../bots-tools-target'
import { BOT_CAPABILITIES_SKILL_METHODS } from './bot-capabilities-skill-methods'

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
        throw new InvalidArgumentError(errorMessage(error))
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
        throw new InvalidArgumentError(errorMessage(error))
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
        throw new InvalidArgumentError(errorMessage(error))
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
        throw new InvalidArgumentError(errorMessage(error))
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
    name: 'bots.capabilities.show',
    ...notShared('workspace'),
    params: BotCapabilitiesShowParams,
    handler: (params, context): BotCapabilitiesBundleShowResult => {
      const bot = targetBot(params, context)
      const store = new BotCapabilityBundleStore(context.runtime.getOrchestrationDb())
      return {
        botId: bot.id,
        record: store.getBundleRecord(bot.id)
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.propose',
    ...notShared('workspace'),
    params: BotCapabilitiesProposeParams,
    handler: async (params, context): Promise<BotCapabilitiesBundleProposeResult> => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      if (params.bundle.botId !== bot.id) {
        throw new InvalidArgumentError(
          `Bundle botId "${params.bundle.botId}" does not match target bot "${bot.id}".`
        )
      }
      const store = new BotCapabilityBundleStore(context.runtime.getOrchestrationDb())
      // Proposals always remain pending_owner_approval in security_approval_requests; never activate here.
      return store.proposeCapabilityBundle({
        bundle: params.bundle,
        originSessionId: params.originSessionId ?? params.callerSessionId ?? null,
        originMessageId: params.originMessageId ?? null
      })
    }
  }),
  ...BOT_CAPABILITIES_SKILL_METHODS
]
