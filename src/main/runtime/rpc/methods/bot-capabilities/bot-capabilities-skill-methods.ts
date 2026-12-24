import {
  BotCapabilitiesSkillsDetailParams,
  BotCapabilitiesSkillsListParams,
  BotCapabilitiesSkillsListSummariesParams,
  BotCapabilitiesSkillsMountParams,
  BotCapabilitiesSkillsRemoveSummaryParams,
  BotCapabilitiesSkillsSetSummaryParams,
  BotCapabilitiesSkillsUnmountParams,
  BotCapabilitiesSkillsVaultListParams
} from '../../../../../shared/rpc-contract/bot-capabilities-params'
import { botHomeFolder } from '../../../../bots/bot-home'
import {
  inspectBotSkills,
  readBotSkillDetail
} from '../../../../bot-capabilities/bot-skills-inspector'
import {
  readSkillSummaries,
  removeSkillSummary,
  setSkillSummary
} from '../../../../bot-capabilities/skill-summaries-store'
import {
  listVaultSkills,
  mountVaultSkillToBot,
  unmountSkillFromBot
} from '../../../../bot-capabilities/skill-vault-store'
import { defineMethod, InvalidArgumentError, notShared } from '../../core'
import { refuseFromLook, targetBot } from '../bots-tools-target'

export const BOT_CAPABILITIES_SKILL_METHODS = [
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
        const mounted = await mountVaultSkillToBot({
          botHome: botHomeFolder(bot),
          skillId: params.skillId,
          agent: bot.agent
        })
        if (params.summary !== undefined) {
          const saved = await setSkillSummary(`own:${params.skillId}`, params.summary)
          return { ...mounted, summary: saved.summary, summaryKey: saved.key }
        }
        return mounted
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
  }),
  defineMethod({
    name: 'bots.capabilities.skills.listSummaries',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsListSummariesParams,
    handler: async () => readSkillSummaries()
  }),
  defineMethod({
    name: 'bots.capabilities.skills.setSummary',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsSetSummaryParams,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      try {
        return await setSkillSummary(params.key, params.summary)
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.capabilities.skills.removeSummary',
    ...notShared('workspace'),
    params: BotCapabilitiesSkillsRemoveSummaryParams,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      try {
        return await removeSkillSummary(params.key)
      } catch (error) {
        throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
      }
    }
  })
]
