// Pure Antigravity Swarm worker transcript status & system attention derivation.

import {
  applyUndeliveredStops,
  extractRunningBackgroundCommandIds,
  type UndeliveredStopNotice
} from './antigravity-swarm-background-commands'
import type {
  SwarmAttentionItem,
  SwarmMember,
  SwarmMemberFailure,
  SwarmMemberStatus
} from './antigravity-swarm-types'

export const SWARM_STUCK_MS = 10 * 60 * 1000
export const SWARM_STEP_ERROR_SETTLE_MS = 60 * 1000

const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i
const APPROVAL_TOOLS = new Set(['ask_permission', 'ask_question'])

export type TranscriptStepFailureInfo = { type: string; status: string; error: string }

export type SwarmTranscriptStatus = {
  last: TranscriptStepFailureInfo | null
  idle: boolean
  background: boolean
  replied: boolean
  replyAsk: string
  approvalPending: boolean
  mtime: number
  bgCommands: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function oneLineSummary(value: string, maxLen = 96): string {
  const out = value
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return out.length > maxLen ? `${out.slice(0, maxLen - 1).trimEnd()}…` : out
}

function parseStep(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isTranscriptTurnEnded(lines: readonly string[]): boolean {
  const results: Record<string, unknown>[] = []
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      return false
    }
    if (step.type === 'GENERIC') {
      results.unshift(step)
      continue
    }
    if (step.type !== 'PLANNER_RESPONSE') {
      return false
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    if (calls.length === 0) {
      return results.length === 0
    }
    const waitIdx = calls.findIndex((c) => isRecord(c) && c.name === 'swarm_wait')
    if (waitIdx === -1) {
      return false
    }
    const waitResult = results[waitIdx]
    return Boolean(waitResult && waitResult.status === 'DONE')
  }
  return false
}

function hasPendingApprovalCall(lines: readonly string[]): boolean {
  const results: Record<string, unknown>[] = []
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      return false
    }
    if (step.type === 'GENERIC') {
      results.unshift(step)
      continue
    }
    if (step.type !== 'PLANNER_RESPONSE') {
      return false
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
    for (let idx = 0; idx < calls.length; idx += 1) {
      const call = calls[idx]
      if (!isRecord(call) || typeof call.name !== 'string' || !APPROVAL_TOOLS.has(call.name)) {
        continue
      }
      const res = results[idx]
      if (!res || res.status === 'RUNNING' || res.status === 'WAITING') {
        return true
      }
    }
    return false
  }
  return false
}

/** Summarizes a worker's transcript tail into idle/background/error/approval flags. */
export function summarizeSwarmTranscriptStatus(
  lines: readonly string[],
  mtime: number,
  undeliveredStops: readonly UndeliveredStopNotice[] = []
): SwarmTranscriptStatus {
  const bgCommands = applyUndeliveredStops(
    extractRunningBackgroundCommandIds(lines),
    undeliveredStops
  )
  const background = bgCommands.length > 0
  let last: TranscriptStepFailureInfo | null = null
  let replied = false
  let replyAsk = ''

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const step = parseStep(lines[i])
    if (!step) {
      continue
    }
    if (!last) {
      last = {
        type: typeof step.type === 'string' ? step.type : '',
        status: typeof step.status === 'string' ? step.status : '',
        error: typeof step.error === 'string' ? oneLineSummary(step.error, 200) : ''
      }
    }
    if (step.type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
      if (calls.length === 0 && typeof step.content === 'string' && step.content.trim()) {
        replied = true
        const trimmed = step.content.trim()
        if (trimmed.includes('?')) {
          replyAsk = oneLineSummary(trimmed, 120)
        }
      }
      break
    }
  }

  const turnEnded = isTranscriptTurnEnded(lines)
  const approvalPending = hasPendingApprovalCall(lines)
  return {
    last,
    idle: turnEnded && !background && !approvalPending,
    background,
    replied,
    replyAsk,
    approvalPending,
    mtime,
    bgCommands
  }
}

export function deriveSwarmMemberStatus(
  member: { killed: boolean; phase?: string; desiredState?: string; wakeMode: string },
  summary: SwarmTranscriptStatus | null
): SwarmMemberStatus {
  if (member.killed) {
    return 'killed'
  }
  const phase = (member.phase ?? '').toUpperCase()
  const desired = (member.desiredState ?? '').toUpperCase()
  if (phase === 'STOPPED' || desired === 'STOPPED') {
    return 'stopped'
  }
  if (summary && typeof summary.idle === 'boolean') {
    return summary.idle ? 'waiting' : 'working'
  }
  const wake = member.wakeMode.toLowerCase()
  if (wake === 'mentions' || wake === 'anything' || wake === 'all' || wake === 'any') {
    return 'waiting'
  }
  return 'working'
}

export function computeSwarmStepFailure(
  summary: SwarmTranscriptStatus | null,
  now: number
): SwarmMemberFailure | null {
  const last = summary?.last
  if (!last) {
    return null
  }
  const modelError = last.type === 'ERROR_MESSAGE'
  const settledToolError =
    last.status === 'ERROR' && now - (summary.mtime || 0) >= SWARM_STEP_ERROR_SETTLE_MS
  if (!modelError && !settledToolError) {
    return null
  }
  const text = last.error
  const reasonCode = modelError ? ('model_error' as const) : ('step_failed' as const)
  return { kind: QUOTA_RE.test(text) ? 'quota' : 'error', text, reasonCode }
}

/** Computes system-level attention alerts (quota/error/stuck/approval) strictly from roster + transcripts. */
export function computeSwarmSystemAttention(
  members: readonly Pick<
    SwarmMember,
    | 'name'
    | 'conversationId'
    | 'role'
    | 'killed'
    | 'roleWorker'
    | 'status'
    | 'failure'
    | 'background'
    | 'transcriptMtime'
    | 'approvalPending'
    | 'replied'
    | 'replyAsk'
  >[],
  now: number
): SwarmAttentionItem[] {
  const out: SwarmAttentionItem[] = []
  for (const m of members) {
    if (m.killed || m.roleWorker) {
      continue
    }
    if (m.failure) {
      out.push({
        id: `sys-${m.name}-${m.failure.kind}`,
        kind: m.failure.kind,
        member: m.name,
        conversationId: m.conversationId,
        detail: m.failure.text,
        ...(m.failure.reasonCode ? { reasonCode: m.failure.reasonCode } : {})
      })
    } else if (m.approvalPending) {
      out.push({
        id: `sys-${m.name}-approval`,
        kind: 'approval',
        member: m.name,
        conversationId: m.conversationId,
        detail: ''
      })
    } else if (m.role === 'coordinator' && m.status === 'waiting' && m.replied && m.replyAsk) {
      out.push({
        id: `sys-${m.name}-approval`,
        kind: 'approval',
        member: m.name,
        conversationId: m.conversationId,
        detail: m.replyAsk
      })
    } else if (
      m.status === 'working' &&
      !m.background &&
      m.transcriptMtime > 0 &&
      now - m.transcriptMtime > SWARM_STUCK_MS
    ) {
      out.push({
        id: `sys-${m.name}-stuck`,
        kind: 'stuck',
        member: m.name,
        conversationId: m.conversationId,
        detail: '',
        since: m.transcriptMtime
      })
    }
  }
  return out
}
