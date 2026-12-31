import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  StandingProgramManifestSchema,
  type ProgramLifecyclePhase,
  type StandingProgramManifest
} from '#shared/programs/standing-program-types'
import { controlPlaneDirectory } from '../bot-capabilities/mount-path-policy'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

const SAFE_PROGRAM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const mirrorWriteQueues = new Map<string, Promise<void>>()

export const VALID_PROGRAM_PHASE_TRANSITIONS: Readonly<
  Record<ProgramLifecyclePhase, readonly ProgramLifecyclePhase[]>
> = {
  setup: ['observe', 'archived'],
  observe: ['active', 'archived'],
  active: ['observe', 'archived'],
  archived: []
}

export type ProgramManifestDbRow = {
  program_id: string
  phase: ProgramLifecyclePhase
  observe_started_at: string | null
  manifest_json: string
  approved_by_owner_at: string
  updated_at: string
}

export type StandingProgramRecord = {
  manifest: StandingProgramManifest
  approvedByOwnerAt: string
  updatedAt: string
}

export type StandingProgramProposeResult = {
  programId: string
  approvalId: string
  payloadDigest: string
  status: 'pending_owner_approval'
  expiresAt: number
}

export function controlPlaneProgramMirrorPath(
  programId: string,
  userDataPath: string = getProfileUserDataPath()
): string {
  const safeId = SAFE_PROGRAM_ID_PATTERN.test(programId)
    ? programId
    : programId.replace(/[^A-Za-z0-9._-]/g, '_')
  return join(controlPlaneDirectory(userDataPath), 'programs', `${safeId}.manifest.json`)
}

export function parseProgramManifestDbRow(raw: unknown): ProgramManifestDbRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const row = Object.fromEntries(Object.entries(raw))
  const phase = row.phase
  if (
    typeof row.program_id !== 'string' ||
    (phase !== 'setup' && phase !== 'observe' && phase !== 'active' && phase !== 'archived') ||
    typeof row.manifest_json !== 'string' ||
    typeof row.approved_by_owner_at !== 'string' ||
    typeof row.updated_at !== 'string'
  ) {
    return null
  }
  return {
    program_id: row.program_id,
    phase,
    observe_started_at: typeof row.observe_started_at === 'string' ? row.observe_started_at : null,
    manifest_json: row.manifest_json,
    approved_by_owner_at: row.approved_by_owner_at,
    updated_at: row.updated_at
  }
}

export function extractManifestFromDecisionCard(decisionCardJson: string): StandingProgramManifest {
  const parsed: unknown = JSON.parse(decisionCardJson)
  const manifest =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'manifest' in parsed
      ? parsed.manifest
      : undefined
  return StandingProgramManifestSchema.parse(manifest)
}

export function toProgramRecord(row: ProgramManifestDbRow): StandingProgramRecord {
  const parsed = StandingProgramManifestSchema.parse(JSON.parse(row.manifest_json))
  return {
    manifest: { ...parsed, phase: row.phase, observeStartedAt: row.observe_started_at },
    approvedByOwnerAt: row.approved_by_owner_at,
    updatedAt: row.updated_at
  }
}

export async function exportReadOnlyProgramMirror(
  record: StandingProgramRecord,
  userDataPath: string,
  readLatest?: () => StandingProgramRecord | null
): Promise<void> {
  const mirrorPath = controlPlaneProgramMirrorPath(record.manifest.programId, userDataPath)
  const previous = mirrorWriteQueues.get(mirrorPath) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      let authoritative = record
      if (readLatest) {
        try {
          authoritative = readLatest() ?? record
        } catch {
          authoritative = record
        }
      }
      await mkdir(dirname(mirrorPath), { recursive: true })
      await writeFileDurable(
        durableWriteTempPath(mirrorPath),
        mirrorPath,
        `${JSON.stringify(authoritative.manifest, null, 2)}\n`
      )
    })
  const tail = next.finally(() => {
    if (mirrorWriteQueues.get(mirrorPath) === tail) {
      mirrorWriteQueues.delete(mirrorPath)
    }
  })
  mirrorWriteQueues.set(mirrorPath, tail)
  await next
}
