// Shared reactive store for Long-Term Projects (Module 3):
// Synchronizes widescreen LongTermProjectsPage and Right Sidebar Home/Items from real SQLite manifests.
import { useEffect, useSyncExternalStore } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callBotRpc, ownBotHost } from '@/lib/bot-hosts'
import { openBotHome } from '@/lib/bot-catalog'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { isBotPrimary } from '#shared/bots/bot-primary'
import type {
  ProgramLifecyclePhase,
  StandingProgramManifest
} from '#shared/programs/standing-program-types'
import type { DeliverableArtifactMimeKind } from '#shared/native-chat/artifacts/deliverable-artifact-types'
import type { Translate } from '@/i18n/use-translate'

const POLL_INTERVAL_MS = 10_000

export type ProgramSubtaskNaturalStatus =
  | 'auto_checked'
  | 'in_progress'
  | 'waiting_prev'
  | 'needs_you'
  | 'done'

export type LongTermProgramSubtaskView = {
  id: string
  title: string
  status: ProgramSubtaskNaturalStatus
  updatedAt: string
}

export type LongTermProgramChannelView = {
  anchorType: string
  anchorKey: string
  targetBotId: string
  requiresOutboundConfirm: boolean
}

export type LongTermProgramDeliverableView = {
  sha256: string
  fileName: string
  title: string
  summary: string | null
  sizeBytes: number
  mimeKind: DeliverableArtifactMimeKind
  previewable: boolean
  updatedAt: number
  resolvedPath: string
}

export type LongTermProgramSummaryView = {
  programId: string
  manifest: StandingProgramManifest
  approvedByOwnerAt: string
  updatedAt: string
  observeDayNumber: number | null
  writeLocked: boolean
  scopeRules: {
    exists: boolean
    relativePath: string
    resolvedPath?: string | null
    lines: string[]
    lineCount: number
  }
  subtasks: LongTermProgramSubtaskView[]
  externalChannels: LongTermProgramChannelView[]
  participantBotIds: string[]
  deliverables: LongTermProgramDeliverableView[]
}

export type LongTermProgramsState = {
  programs: readonly LongTermProgramSummaryView[]
  loaded: boolean
  generatedAt: number
}

const EMPTY_STATE: LongTermProgramsState = {
  programs: [],
  loaded: false,
  generatedAt: 0
}

let cachedState: LongTermProgramsState = EMPTY_STATE
let inflight: Promise<LongTermProgramsState> | null = null
const listeners = new Set<() => void>()
let subscriberCount = 0
let stopPolling: (() => void) | null = null

function emit(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Ignore subscriber error
    }
  }
}

export function getCachedLongTermPrograms(): LongTermProgramsState {
  return cachedState
}

export function resetLongTermProgramsCacheForTests(): void {
  cachedState = EMPTY_STATE
  inflight = null
  emit()
}

export async function refreshLongTermPrograms(): Promise<LongTermProgramsState> {
  if (inflight) {
    return inflight
  }
  inflight = callBotRpc<{ programs?: LongTermProgramSummaryView[]; generatedAt?: number }>(
    ownBotHost(),
    'harness.programs.list',
    { includeArchived: true }
  )
    .then((result) => {
      cachedState = {
        programs: Array.isArray(result?.programs) ? result.programs : [],
        loaded: true,
        generatedAt: typeof result?.generatedAt === 'number' ? result.generatedAt : Date.now()
      }
      emit()
      return cachedState
    })
    .catch(() => {
      if (!cachedState.loaded) {
        cachedState = { ...cachedState, loaded: true }
        emit()
      }
      return cachedState
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export async function transitionLongTermProgramPhase(
  programId: string,
  nextPhase: ProgramLifecyclePhase
): Promise<void> {
  await callBotRpc(ownBotHost(), 'harness.programs.transitionPhase', {
    programId,
    nextPhase
  })
  await refreshLongTermPrograms()
}

function attachPolling(): () => void {
  subscriberCount += 1
  if (subscriberCount === 1) {
    void refreshLongTermPrograms()
    stopPolling = installWindowVisibilityInterval({
      intervalMs: POLL_INTERVAL_MS,
      slowWhileUnfocused: true,
      run: () => {
        void refreshLongTermPrograms()
      }
    })
  }
  return () => {
    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0 && stopPolling) {
      stopPolling()
      stopPolling = null
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useLongTermPrograms(): LongTermProgramsState {
  const state = useSyncExternalStore(
    subscribe,
    getCachedLongTermPrograms,
    getCachedLongTermPrograms
  )
  useEffect(() => attachPolling(), [])
  return state
}

export type ProgramScopeRulesReadResult = {
  scope: string
  resolvedPath: string
  relativePath: string
  exists: boolean
  content: string | null
  lineCount: number
}

export async function readProgramScopeRules(
  scopeKey: string
): Promise<ProgramScopeRulesReadResult | null> {
  try {
    const result = await callBotRpc<ProgramScopeRulesReadResult>(ownBotHost(), 'memory.show', {
      scope: scopeKey
    })
    return result && typeof result.relativePath === 'string' ? result : null
  } catch {
    return null
  }
}

export function openLongTermProgram(programId?: string | null): void {
  appStoreActions.openProgramsPage(programId ?? null)
}

/** Navigates directly to the Primary Bot's Home Chat for conversational creation or discussion. */
export function openPrimaryBotHomeChat(): boolean {
  const bots = readBots()
  if (bots.length === 0) {
    appStoreActions.setActiveView('terminal')
    return false
  }
  const primaryBotId = useAppStore.getState().primaryBotId ?? null
  const primary =
    bots.find((bot) => isBotPrimary(primaryBotId, bot) || bot.harnessRole === 'primary-router') ??
    bots[0]!
  appStoreActions.setActiveView('terminal')
  openBotHome(primary)
  return true
}

/** Natural-language phase badge (never exposes raw `observe` / `manifest` jargon). */
export function formatProgramPhaseLabel(
  program: Pick<LongTermProgramSummaryView, 'manifest' | 'observeDayNumber'>,
  t: Translate,
  variant: 'full' | 'compact' = 'full'
): string {
  switch (program.manifest.phase) {
    case 'setup':
      return t('programs.phase.setup', 'Preparing')
    case 'observe': {
      if (variant === 'compact') {
        return t('programs.phase.observeCompact', 'Trial')
      }
      const totalDays = program.manifest.observeMinDays
      if (totalDays > 0 && program.observeDayNumber !== null) {
        return t('programs.phase.observeDay', 'Trial · Day {{day}}/{{total}}', {
          day: program.observeDayNumber,
          total: totalDays
        })
      }
      return t('programs.phase.observeReadOnly', 'Trial · Read-only')
    }
    case 'active':
      return variant === 'compact'
        ? t('programs.phase.activeCompact', 'Active')
        : t('programs.phase.active', 'Running')
    case 'archived':
      return t('programs.phase.archived', 'Archived')
  }
}

export function programPhaseDotClass(phase: ProgramLifecyclePhase): string {
  switch (phase) {
    case 'observe':
      return 'bg-amber-500'
    case 'active':
      return 'bg-emerald-500'
    case 'setup':
      return 'bg-sky-500'
    case 'archived':
      return 'bg-muted-foreground/50'
  }
}

export function programPhaseBadgeClass(phase: ProgramLifecyclePhase): string {
  switch (phase) {
    case 'observe':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    case 'active':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
    case 'setup':
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
    case 'archived':
      return 'bg-muted text-muted-foreground'
  }
}
