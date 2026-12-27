import type { BotCapabilityBundleRecord } from '../../shared/bot-capabilities/bot-capabilities-types'
import type { Bot } from '../../shared/bot-types'
import type {
  ContextBundle,
  ContextBundleRole
} from '../../shared/memory/three-domain-memory-types'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import type { BotProjectRuntimeEnvStore } from '../bots/bot-project-runtime-env'

export type BotStructuredSessionWiringReturn = Required<
  Pick<
    StructuredAgentSessionRuntimeDeps,
    | 'resolveSessionInstructions'
    | 'resolveSessionEnv'
    | 'resolveSessionToolServers'
    | 'launchTools'
    | 'resolveSessionLinkedSkills'
    | 'resolveSessionOwnSkills'
    | 'prepareSessionLinkedSkills'
    | 'reportSessionLinkedSkills'
    | 'prepareSessionLaunch'
    | 'onProviderSwitched'
    | 'onContextCleared'
    | 'resolveDefaultTargetSelection'
    | 'configuredPermissionMode'
    | 'turnContext'
    | 'readOnlySession'
    | 'quietTurnEnd'
    | 'isBotHome'
  >
>
import {
  appendBotBoundProjectInstructions,
  getBotPrimaryProjectRepoId
} from '../bots/bot-project-session-context'
import { botHomeFolder } from '../bots/bot-home'
import { appendBotAuthorizedCliInstructions } from '../cli-tools/bot-cli-allowlist-store'
import { assembleFrozenContextBundle, formatFencedMemoryBlock } from './context-assembler'
import { resolveScopeKey } from './scope-key-resolver'

/** Resolves the three-domain memory scopeKey for a bot's bound project/repository. */
export async function resolveBotScopeMemoryKey(
  bot: Pick<Bot, 'projectId'> | null | undefined,
  store: BotProjectRuntimeEnvStore | undefined,
  options?: { memoryRoot?: string }
): Promise<string | null> {
  if (!bot) {
    return null
  }
  const project =
    bot.projectId && store?.getProjects
      ? (store.getProjects().find((entry) => entry.id === bot.projectId) ?? null)
      : null
  if (!project) {
    return 'shared'
  }
  const primaryRepoId = getBotPrimaryProjectRepoId(bot, store)
  const primaryRepo = primaryRepoId ? store?.getRepo?.(primaryRepoId) : undefined
  return resolveScopeKey({
    repoId: primaryRepo?.id ?? null,
    repoName: primaryRepo?.displayName ?? null,
    repoPath: primaryRepo?.path ?? null,
    projectId: project.id,
    memoryRoot: options?.memoryRoot
  })
}

function resolveBotContextBundleRole(
  bot: Pick<Bot, 'harnessRole'> | null | undefined,
  explicitRole?: ContextBundleRole
): ContextBundleRole {
  if (explicitRole) {
    return explicitRole
  }
  if (bot?.harnessRole === 'verifier') {
    return 'verifier'
  }
  if (bot?.harnessRole === 'composable-worker') {
    return 'worker'
  }
  return 'primary'
}

/** Appends a launch-frozen, fenced three-domain ContextBundle (SCOPE.md + shared/index.md) to session instructions. */
export async function appendBotFrozenScopeMemoryInstructions(
  base: string | null,
  bot: Pick<Bot, 'projectId' | 'harnessRole'> | null,
  store: BotProjectRuntimeEnvStore | undefined,
  options?: {
    memoryRoot?: string
    roleView?: ContextBundleRole
    scopeKey?: string | null
    explicitPointers?: readonly string[]
    onBundleAssembled?: (bundle: ContextBundle) => void
  }
): Promise<string | null> {
  if (!base || !bot) {
    return base
  }
  const roleView = resolveBotContextBundleRole(bot, options?.roleView)
  const scopeKey =
    options?.scopeKey !== undefined
      ? options.scopeKey
      : await resolveBotScopeMemoryKey(bot, store, { memoryRoot: options?.memoryRoot })
  const bundle = await assembleFrozenContextBundle({
    roleView,
    scopeKey,
    memoryRoot: options?.memoryRoot,
    explicitPointers: options?.explicitPointers
  })
  options?.onBundleAssembled?.(bundle)
  const fenced = formatFencedMemoryBlock(bundle)
  return fenced ? `${base}\n\n## Scope & Shared Memory\n\n${fenced}` : base
}

/** Composes bound project instructions, launch-frozen scope memory, and SQLite-backed CLI instructions. */
export async function composeBotHarnessSessionInstructions(args: {
  base: string | null
  bot: Pick<Bot, 'id' | 'folder' | 'projectId' | 'harnessRole'> | null
  store: BotProjectRuntimeEnvStore | undefined
  memoryRoot?: string
  cliRegistryUserDataPath?: string
  capabilityBundles?: { getBundleRecord: (botId: string) => BotCapabilityBundleRecord | null }
  onBundleAssembled?: (bundle: ContextBundle) => void
}): Promise<string | null> {
  const withProject = await appendBotBoundProjectInstructions(args.base, args.bot, args.store)
  const withScopeMemory = await appendBotFrozenScopeMemoryInstructions(
    withProject,
    args.bot,
    args.store,
    { memoryRoot: args.memoryRoot, onBundleAssembled: args.onBundleAssembled }
  )
  return appendBotAuthorizedCliInstructions(
    withScopeMemory,
    args.bot ? botHomeFolder(args.bot) : null,
    args.cliRegistryUserDataPath,
    args.bot ? { botId: args.bot.id, bundleStore: args.capabilityBundles } : undefined
  )
}
