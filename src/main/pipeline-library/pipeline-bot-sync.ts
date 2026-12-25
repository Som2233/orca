import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import { BOT_AGENT_SKILLS_FOLDERS } from '../../shared/bots/bot-package'
import { normalizePrimaryBotId } from '../../shared/bots/bot-primary'
import type { PipelineEntry } from '../../shared/pipeline-library/pipeline-library-types'
import { lstatOrNull } from './pipeline-library-fs-guards'
import { isPipelineVisibleInContext } from './pipeline-scope-filter'
import {
  copyPipelineIntoTargetDir,
  MANAGED_PIPELINES_MANIFEST_VERSION,
  readManagedManifest,
  removeManagedEntrySafely,
  resolveTargetSkillDir,
  writeManagedManifest
} from './pipeline-bot-sync-fs'
import { botHomeFolder } from '../bots/bot-home'
import {
  mergeBotEffectiveSkillRepoIds,
  type BotProjectRuntimeEnvStore
} from '../bots/bot-project-runtime-env'
import type { Bot } from '../../shared/bot-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { isProjectKanbanEnabled } from '../../shared/settings/project-kanban-setting'
import { getDefaultPipelineLibraryService } from './pipeline-library-service'

export type PipelineBotSyncTarget = {
  botId: string
  homeDir: string
  agent?: AgentType | null
  projectId?: string | null
  projectIds?: readonly string[]
  /** Optional explicit Hermes skills root (for Hermes bots whose skills live in HERMES_HOME/skills). */
  hermesSkillsDir?: string | null
}

function targetSkillDirsForBot(
  target: PipelineBotSyncTarget,
  canonicalHome: string
): { path: string; allowOutsideHome: boolean }[] {
  const specs: { path: string; allowOutsideHome: boolean }[] = [
    {
      path: resolve(canonicalHome, ...BOT_AGENT_SKILLS_FOLDERS.agents.split('/')),
      allowOutsideHome: false
    },
    {
      path: resolve(canonicalHome, ...BOT_AGENT_SKILLS_FOLDERS.claude.split('/')),
      allowOutsideHome: false
    }
  ]
  if (target.hermesSkillsDir?.trim()) {
    specs.push({ path: resolve(target.hermesSkillsDir.trim()), allowOutsideHome: true })
  } else if (target.agent === 'hermes') {
    specs.push({ path: resolve(canonicalHome, '.hermes', 'skills'), allowOutsideHome: false })
  }
  const seen = new Set<string>()
  return specs.filter((spec) => {
    const key = process.platform === 'win32' ? spec.path.toLowerCase() : spec.path
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/**
 * Synchronously mirrors each bot's authorized active pipelines into its skill folders
 * (`.agents/skills`, `.claude/skills`, and Hermes skills when applicable) and immediately removes
 * any stale managed copies whose scope changed or that were disabled/deleted.
 */
export async function syncManagedBotPipelineCopies(args: {
  activePipelines: readonly PipelineEntry[]
  targets: readonly PipelineBotSyncTarget[]
  primaryBotId?: string | null
}): Promise<void> {
  const { activePipelines, targets, primaryBotId } = args
  for (const target of targets) {
    const homeStats = await lstatOrNull(target.homeDir)
    if (!homeStats || homeStats.isSymbolicLink() || !homeStats.isDirectory()) {
      continue
    }
    const canonicalHome = await realpath(target.homeDir).catch(() => null)
    if (!canonicalHome) {
      continue
    }
    const permitted = activePipelines.filter(
      (entry) =>
        entry.state === 'active' &&
        isPipelineVisibleInContext(entry, {
          botId: target.botId,
          primaryBotId,
          projectId: target.projectId,
          projectIds: target.projectIds,
          agent: target.agent
        })
    )
    const permittedBySlug = new Map(permitted.map((entry) => [entry.slug, entry]))
    const manifest = await readManagedManifest(target.homeDir, canonicalHome)
    const activeTargetDirs = new Set<string>()
    for (const spec of targetSkillDirsForBot(target, canonicalHome)) {
      if (permittedBySlug.size === 0 && !(await lstatOrNull(spec.path))) {
        continue
      }
      const resolved = await resolveTargetSkillDir(spec.path, canonicalHome, spec.allowOutsideHome)
      if (resolved) {
        activeTargetDirs.add(resolved)
      }
    }

    for (const [prevDir, prevSlugs] of Object.entries(manifest.dirs)) {
      if (activeTargetDirs.has(prevDir)) {
        continue
      }
      for (const slug of prevSlugs) {
        await removeManagedEntrySafely(prevDir, slug)
      }
    }

    const nextDirs: Record<string, string[]> = {}
    for (const skillDir of activeTargetDirs) {
      const prevManaged = new Set(manifest.dirs[skillDir] ?? [])
      for (const slug of prevManaged) {
        if (!permittedBySlug.has(slug)) {
          await removeManagedEntrySafely(skillDir, slug)
        }
      }
      if (permittedBySlug.size === 0) {
        continue
      }
      const syncedSlugs: string[] = []
      for (const [slug, entry] of permittedBySlug) {
        const ok = await copyPipelineIntoTargetDir(
          entry.directoryPath,
          skillDir,
          slug,
          prevManaged.has(slug)
        )
        if (ok) {
          syncedSlugs.push(slug)
        }
      }
      if (syncedSlugs.length > 0) {
        nextDirs[skillDir] = syncedSlugs.sort()
      }
    }

    await writeManagedManifest(target.homeDir, canonicalHome, {
      version: MANAGED_PIPELINES_MANIFEST_VERSION,
      dirs: nextDirs
    })
  }
}

export async function syncBotLaunchPipelineCopies(
  target: PipelineBotSyncTarget,
  primaryBotId: string | null
): Promise<void> {
  try {
    const activePipelines = (await getDefaultPipelineLibraryService().list()).active
    await syncManagedBotPipelineCopies({ activePipelines, primaryBotId, targets: [target] })
  } catch (error) {
    console.warn('[bots] managed pipeline skills could not be synced', target.botId, error)
  }
}

export type PrimaryBotStoreReader = {
  getBots?: () => readonly Bot[]
  getSettings?: () => Partial<Pick<GlobalSettings, 'experimentalProjectKanban'>> | undefined
  getUI?: () => { primaryBotId?: string | null }
  getUIState?: () => { primaryBotId?: string | null }
}

/** Aligns primary-bot pipeline scope with M6 `ui.primaryBotId`, falling back to the first bot. */
export function resolveEffectivePrimaryBotId(
  store: PrimaryBotStoreReader | null | undefined,
  bots?: readonly Pick<Bot, 'id'>[]
): string | null {
  const rawPrimary = store?.getUI?.()?.primaryBotId ?? store?.getUIState?.()?.primaryBotId
  const configured = normalizePrimaryBotId(rawPrimary)
  if (configured) {
    return configured
  }
  const list = bots ?? store?.getBots?.() ?? []
  return list[0]?.id ?? null
}

/** Re-syncs bot pipeline copies whenever persisted `ui.primaryBotId` changes. */
export function watchPrimaryBotChangesForPipelineSync(
  store:
    | (PrimaryBotStoreReader & {
        onUIChanged?: (listener: (ui: { primaryBotId?: string | null }) => void) => () => void
      })
    | null
    | undefined,
  onPrimaryBotChanged: () => void | Promise<void>
): () => void {
  if (!store?.onUIChanged) {
    return () => {}
  }
  let previous = normalizePrimaryBotId(
    store.getUI?.()?.primaryBotId ?? store.getUIState?.()?.primaryBotId
  )
  return store.onUIChanged((ui) => {
    const next = normalizePrimaryBotId(ui.primaryBotId)
    if (next === previous) {
      return
    }
    previous = next
    void Promise.resolve(onPrimaryBotChanged()).catch((error) => {
      console.warn(
        '[bots] managed pipeline skills could not be synced after primary bot change',
        error
      )
    })
  })
}

/** Re-syncs bot pipeline copies immediately when experimentalProjectKanban transitions false -> true. */
export function watchProjectKanbanToggleForPipelineSync(
  store:
    | (PrimaryBotStoreReader & {
        onSettingsChanged?: (
          listener: (
            updates: Partial<GlobalSettings>,
            settings: Partial<Pick<GlobalSettings, 'experimentalProjectKanban'>>
          ) => void
        ) => () => void
      })
    | null
    | undefined,
  onEnabled: () => void | Promise<void>
): () => void {
  if (!store?.onSettingsChanged) {
    return () => {}
  }
  let wasEnabled = isProjectKanbanEnabled(store.getSettings?.())
  return store.onSettingsChanged((updates, settings) => {
    if (!('experimentalProjectKanban' in updates)) {
      return
    }
    const nextEnabled = isProjectKanbanEnabled(settings)
    const transitionedOn = !wasEnabled && nextEnabled
    wasEnabled = nextEnabled
    if (!transitionedOn) {
      return
    }
    void Promise.resolve(onEnabled()).catch((error) => {
      console.warn(
        '[bots] managed pipeline skills could not be synced after enabling project kanban',
        error
      )
    })
  })
}

export function wrapBotLaunchWithPipelineSync<TRecord, TArgs extends unknown[]>(
  prepareOwnSkills: (record: TRecord, ...rest: TArgs) => Promise<void>,
  botOfRecord: (record: TRecord) => Bot | null,
  getStore: () => PrimaryBotStoreReader & BotProjectRuntimeEnvStore
): (record: TRecord, ...rest: TArgs) => Promise<void> {
  return async (record, ...rest) => {
    await prepareOwnSkills(record, ...rest)
    const bot = botOfRecord(record)
    if (!bot) {
      return
    }
    const store = getStore()
    if (!isProjectKanbanEnabled(store?.getSettings?.())) {
      return
    }
    await syncBotLaunchPipelineCopies(
      {
        botId: bot.id,
        homeDir: botHomeFolder(bot),
        agent: bot.agent,
        projectId: bot.projectId ?? null,
        projectIds: mergeBotEffectiveSkillRepoIds(bot, store)
      },
      resolveEffectivePrimaryBotId(store)
    )
  }
}
