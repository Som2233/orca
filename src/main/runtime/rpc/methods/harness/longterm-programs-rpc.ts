// Module 3 backend RPCs: real-time projection of standing program manifests, scope redlines,
// linked subtasks, resource boundaries, CAS deliverables, and local-only phase lock transitions.
import type {
  ProgramLifecyclePhase,
  StandingProgramManifest
} from '#shared/programs/standing-program-types'
import {
  StandingProgramStore,
  type StandingProgramStoreOptions
} from '../../../../bots/standing-program-store'
import { showThreeDomainMemory } from '../../../../memory/three-domain-memory-service'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../core'
import { listCasDeliverables } from './deliverables-cas-store'
import {
  computeObserveDayNumber,
  extractScopeRedlineSummary,
  matchProgramDeliverables,
  readProgramAnchors,
  readProgramSubtasks,
  type LongTermProgramChannelView,
  type LongTermProgramDeliverableView,
  type LongTermProgramSubtaskView
} from './longterm-programs-queries'
import { assertHighAssuranceApprovalCaller } from './security-approval-methods'

export type {
  LongTermProgramChannelView,
  LongTermProgramDeliverableView,
  LongTermProgramSubtaskView,
  ProgramSubtaskNaturalStatus
} from './longterm-programs-queries'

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
    resolvedPath: string | null
    lines: string[]
    lineCount: number
  }
  subtasks: LongTermProgramSubtaskView[]
  externalChannels: LongTermProgramChannelView[]
  participantBotIds: string[]
  deliverables: LongTermProgramDeliverableView[]
}

export type LongTermProgramsListResponse = {
  programs: LongTermProgramSummaryView[]
  generatedAt: number
}

export type LongTermProgramTransitionResponse = {
  programId: string
  phase: ProgramLifecyclePhase
  observeStartedAt: string | null
  observeDayNumber: number | null
  writeLocked: boolean
  updatedAt: string
}

export async function readLongTermProgramsList(
  db: OrchestrationDb,
  params?: { includeArchived?: boolean },
  options?: StandingProgramStoreOptions & { memoryRoot?: string }
): Promise<LongTermProgramsListResponse> {
  const nowMs = options?.now?.() ?? Date.now()
  const store = new StandingProgramStore(db, options)
  const records = store
    .listPrograms()
    .filter((record) => params?.includeArchived !== false || record.manifest.phase !== 'archived')

  const { items: allDeliverables } = await listCasDeliverables({
    userDataPath: options?.userDataPath,
    limit: 200
  })

  const programs: LongTermProgramSummaryView[] = []
  for (const record of records) {
    const { manifest } = record
    const anchors = readProgramAnchors(db, manifest.programId, manifest.scopeKey)
    const participantBots = new Set<string>(anchors.botIds)
    const subtasks = readProgramSubtasks(
      db,
      manifest.programId,
      manifest.scopeKey,
      anchors.dispatchIds,
      participantBots
    )
    const scopeDoc = await showThreeDomainMemory(
      { scope: manifest.scopeKey },
      { memoryRoot: options?.memoryRoot }
    ).catch(() => null)
    const rulesLines = extractScopeRedlineSummary(scopeDoc?.content ?? null)
    programs.push({
      programId: manifest.programId,
      manifest,
      approvedByOwnerAt: record.approvedByOwnerAt,
      updatedAt: record.updatedAt,
      observeDayNumber: computeObserveDayNumber(
        manifest.phase,
        manifest.observeStartedAt,
        manifest.observeMinDays,
        nowMs
      ),
      writeLocked: manifest.phase === 'observe',
      scopeRules: {
        exists: scopeDoc?.exists === true,
        relativePath: scopeDoc?.relativePath ?? `scopes/${manifest.scopeKey}/SCOPE.md`,
        resolvedPath: scopeDoc?.resolvedPath ?? null,
        lines: rulesLines,
        lineCount: scopeDoc?.lineCount ?? 0
      },
      subtasks,
      externalChannels: anchors.channels,
      participantBotIds: [...participantBots],
      deliverables: matchProgramDeliverables(allDeliverables, manifest)
    })
  }
  return { programs, generatedAt: nowMs }
}

/** Local-owner-only phase switch (setup -> observe, observe <-> active, * -> archived). */
export async function transitionLongTermProgramPhaseRpc(
  db: OrchestrationDb,
  params: { programId: string; nextPhase: ProgramLifecyclePhase },
  context: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceParentId' | 'callerScope'>,
  options?: StandingProgramStoreOptions
): Promise<LongTermProgramTransitionResponse> {
  assertHighAssuranceApprovalCaller(context)
  const nowMs = options?.now?.() ?? Date.now()
  const store = new StandingProgramStore(db, options)
  const updated = await store.transitionPhase(params.programId, params.nextPhase)
  return {
    programId: updated.manifest.programId,
    phase: updated.manifest.phase,
    observeStartedAt: updated.manifest.observeStartedAt ?? null,
    observeDayNumber: computeObserveDayNumber(
      updated.manifest.phase,
      updated.manifest.observeStartedAt,
      updated.manifest.observeMinDays,
      nowMs
    ),
    writeLocked: updated.manifest.phase === 'observe',
    updatedAt: updated.updatedAt
  }
}
