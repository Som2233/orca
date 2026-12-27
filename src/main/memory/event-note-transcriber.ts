// Zero-token host event note transcriber writing atomic inbox notes via Wave 1 writer (SRC-32).
import { containsSecretText, redactBotText } from '../../shared/bots/bot-text-scan'
import type { MemoryNoteResult } from '../../shared/memory/three-domain-memory-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { writeThreeDomainMemoryNote } from './three-domain-memory-note-writer'

export type PitfallEventReason =
  | 'step1_probe_rejected'
  | 'verifier_rejected'
  | 'watchdog_deadlock_interrupt'
  | 'auth_or_rate_limit_challenge'

export type TranscribePitfallNoteInput = {
  scope: string
  reason: PitfallEventReason
  summary: string
  evidenceLines?: readonly string[]
  remediation?: string
  actor?: string
  callerSessionId?: string | null
  dispatchId?: string | null
  askId?: string | null
  runId?: string | null
  itemNumber?: number
  commitSha?: string | null
  roles?: readonly string[]
  db?: OrchestrationDb | null
  memoryRoot?: string
  now?: Date
}

export type TranscribeWorkflowCandidateInput = {
  scope?: string
  title: string
  trigger: string
  steps: readonly string[]
  verificationCommand?: string
  actor?: string
  callerSessionId?: string | null
  dispatchId?: string | null
  askId?: string | null
  runId?: string | null
  itemNumber?: number
  commitSha?: string | null
  roles?: readonly string[]
  db?: OrchestrationDb | null
  memoryRoot?: string
  now?: Date
}

function sanitizeTextForNote(raw: string): string {
  const redacted = redactBotText(raw).text
  if (containsSecretText(redacted)) {
    return '[redacted: secret-like material stripped by host transcriber]'
  }
  return redacted.trim()
}

function sanitizeBulletLines(lines: readonly string[] | undefined, limit: number): string[] {
  if (!lines || lines.length === 0) {
    return []
  }
  const clean: string[] = []
  for (const line of lines) {
    if (clean.length >= limit) {
      break
    }
    const text = sanitizeTextForNote(line)
    if (text) {
      clean.push(`- ${text.slice(0, 240)}`)
    }
  }
  return clean
}

function buildExtraSources(input: { commitSha?: string | null }): string[] {
  const sources: string[] = []
  const sha = input.commitSha?.trim()
  if (sha) {
    sources.push(`commit:${sha}`)
  }
  return sources
}

/**
 * Zero-token host transcriber for negative feedback (Step 1 / Verifier rejection,
 * Watchdog 0-diff deadlock interrupt, or Auth/rate-limit challenge).
 * Delegates to `writeThreeDomainMemoryNote` so SQLite `tainted_external`, authentic `source`
 * anchors, 60-line cap, and `looksSecret` checks are enforced uniformly.
 */
export async function transcribePitfallNote(
  input: TranscribePitfallNoteInput
): Promise<MemoryNoteResult> {
  const safeSummary = sanitizeTextForNote(input.summary) || 'Recorded host pitfall event.'
  const safeEvidence = sanitizeBulletLines(input.evidenceLines, 12)
  const safeRemediation = input.remediation ? sanitizeTextForNote(input.remediation) : null

  const bodyLines = [
    `Event: ${input.reason}`,
    `Summary: ${safeSummary}`,
    ...(safeEvidence.length > 0 ? ['Evidence:', ...safeEvidence] : []),
    ...(safeRemediation ? [`Avoidance: ${safeRemediation}`] : [])
  ]

  return writeThreeDomainMemoryNote(
    {
      scope: input.scope,
      kind: 'pitfall',
      body: bodyLines.join('\n'),
      actor: input.actor ?? 'host-transcriber',
      callerSessionId: input.callerSessionId ?? undefined,
      dispatchId: input.dispatchId ?? undefined,
      askId: input.askId ?? undefined,
      runId: input.runId ?? undefined,
      itemNumber: input.itemNumber,
      roles: input.roles ? [...input.roles] : undefined,
      source: buildExtraSources(input)
    },
    {
      db: input.db,
      callerSessionId: input.callerSessionId,
      memoryRoot: input.memoryRoot,
      now: input.now
    }
  )
}

/**
 * Zero-token host transcriber for clean multi-step `verified` completions, emitting an atomic
 * `workflow-candidate` note into `shared` (or target scope) inbox for offline Dreamer clustering.
 */
export async function transcribeWorkflowCandidate(
  input: TranscribeWorkflowCandidateInput
): Promise<MemoryNoteResult> {
  const safeTitle = sanitizeTextForNote(input.title) || 'Verified multi-step workflow'
  const safeTrigger = sanitizeTextForNote(input.trigger) || 'Recurring multi-step task'
  const safeSteps = sanitizeBulletLines(input.steps, 16)
  const safeVerify = input.verificationCommand
    ? sanitizeTextForNote(input.verificationCommand)
    : null

  const bodyLines = [
    `Workflow: ${safeTitle}`,
    `Trigger: ${safeTrigger}`,
    ...(safeSteps.length > 0 ? ['Steps:', ...safeSteps] : []),
    ...(safeVerify ? [`Verification: ${safeVerify}`] : [])
  ]

  return writeThreeDomainMemoryNote(
    {
      scope: input.scope ?? 'shared',
      kind: 'workflow-candidate',
      body: bodyLines.join('\n'),
      actor: input.actor ?? 'host-transcriber',
      callerSessionId: input.callerSessionId ?? undefined,
      dispatchId: input.dispatchId ?? undefined,
      askId: input.askId ?? undefined,
      runId: input.runId ?? undefined,
      itemNumber: input.itemNumber,
      roles: input.roles ? [...input.roles] : undefined,
      source: buildExtraSources(input)
    },
    {
      db: input.db,
      callerSessionId: input.callerSessionId,
      memoryRoot: input.memoryRoot,
      now: input.now
    }
  )
}
