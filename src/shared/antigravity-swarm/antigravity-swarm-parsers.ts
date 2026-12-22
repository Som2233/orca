// Pure parsers for Antigravity Swarm metadata files: swarm.json (<= 4 KB), members.json,
// plan.json (<= 64 KB), and bounded view.json goal/workstream summary (<= 64 KB).

import type {
  SwarmPlan,
  SwarmPlanGoal,
  SwarmPlanThread,
  SwarmSnapshot,
  SwarmSourceAnchor,
  SwarmViewSummary,
  SwarmViewWorkstream,
  SwarmViewWorkstreamState
} from './antigravity-swarm-types'

export const SWARM_ANCHOR_MAX_BYTES = 4 * 1024
export const SWARM_PLAN_MAX_BYTES = 64 * 1024
export const SWARM_VIEW_MAX_BYTES = 64 * 1024
export const SWARM_MEMBERS_MAX_BYTES = 512 * 1024

const LEGACY_ROLE_WORKER_RE = /^(narrator|monitor)(?:-\d+)?$/
const NARRATOR_RE = /^narrator(?:-(\d+))?$/
const WORKSTREAM_STATES: readonly SwarmViewWorkstreamState[] = [
  'active',
  'blocked',
  'review',
  'queued',
  'done',
  'failed'
]
const DONE_TASK_RE = /^(?:\[x\]|(?:done|completed|finished)\b|✓|✔)/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value === 'string') {
    return value.slice(0, maxLen).trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen).trim()
  }
  return ''
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function recordList(value: unknown, maxLen: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return []
  }
  const out: Record<string, unknown>[] = []
  for (const item of value) {
    if (out.length >= maxLen) {
      break
    }
    if (isRecord(item)) {
      out.push(item)
    }
  }
  return out
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

export function swarmRoleOf(name: string, entry?: { role?: string }): string {
  const stored = (entry?.role ?? '').trim().toLowerCase()
  if (stored) {
    return stored
  }
  if (name === 'coordinator') {
    return 'coordinator'
  }
  const legacy = LEGACY_ROLE_WORKER_RE.exec(name.toLowerCase())
  return legacy ? legacy[1] : 'worker'
}

export function isSwarmRoleWorker(name: string, entry?: { role?: string }): boolean {
  const role = swarmRoleOf(name, entry)
  return role === 'narrator' || role === 'monitor'
}

export function narratorRankOf(name: string, role: string): number {
  if (role !== 'narrator') {
    return -1
  }
  const match = NARRATOR_RE.exec(name) ?? /-(\d+)$/.exec(name)
  return match?.[1] ? Number(match[1]) : 1
}

export function localSwarmSourceAnchor(swarmId: string): SwarmSourceAnchor {
  return { backend: 'local', swarmId, db: '', isLocal: true }
}

function parseBoundedJsonObject(text: string, maxBytes: number): Record<string, unknown> | null {
  if (utf8ByteLength(text) > maxBytes) {
    return null
  }
  try {
    const raw: unknown = JSON.parse(text)
    return isRecord(raw) ? raw : null
  } catch {
    return null
  }
}

function parseGoalObject(value: unknown): SwarmPlanGoal | null {
  if (!isRecord(value)) {
    return null
  }
  const title = clampString(value.title, 200)
  const line = clampString(value.line, 300)
  return title || line ? { title, line } : null
}

/** Parses swarm.json (<= 4 KB) into a local vs remote-board anchor descriptor. */
export function parseSwarmAnchor(text: string, fallbackSwarmId = ''): SwarmSourceAnchor | null {
  const raw = parseBoundedJsonObject(text, SWARM_ANCHOR_MAX_BYTES)
  if (!raw) {
    return null
  }
  const backend =
    typeof raw.backend === 'string' && raw.backend.trim() ? raw.backend.trim() : 'local'
  const swarmId =
    typeof raw.swarm_id === 'string' && raw.swarm_id.trim() ? raw.swarm_id.trim() : fallbackSwarmId
  const db = typeof raw.db === 'string' ? raw.db.trim() : ''
  return { backend, swarmId, db, isLocal: backend === 'local' }
}

export type ParsedSwarmRosterMember = {
  name: string
  conversationId: string
  model: string
  role: string
  roleWorker: boolean
  narratorRank: number
  wakeMode: string
  phase?: string
  desiredState?: string
  waitSince: number
  killed: boolean
}

export type ParsedSwarmRoster = {
  title: string
  members: Record<string, ParsedSwarmRosterMember>
}

/** Parses Antigravity's members.json roster with role-worker and kill detection. */
export function parseSwarmMembers(text: string): ParsedSwarmRoster | null {
  const raw = parseBoundedJsonObject(text, SWARM_MEMBERS_MAX_BYTES)
  if (!raw) {
    return null
  }
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 200).trim() : ''
  const rawMembers = isRecord(raw.members) ? raw.members : {}
  const members: Record<string, ParsedSwarmRosterMember> = {}
  for (const [name, entry] of Object.entries(rawMembers)) {
    if (!isRecord(entry)) {
      continue
    }
    const storedRole = typeof entry.role === 'string' ? entry.role : ''
    const role = swarmRoleOf(name, { role: storedRole })
    const phase = typeof entry.phase === 'string' && entry.phase ? entry.phase : undefined
    const desiredState =
      typeof entry.desired_state === 'string' && entry.desired_state
        ? entry.desired_state
        : undefined
    const model =
      (typeof entry.model === 'string' ? entry.model : '') ||
      (typeof entry.applied_model === 'string' ? entry.applied_model : '') ||
      (typeof entry.desired_model === 'string' ? entry.desired_model : '')
    members[name] = {
      name,
      conversationId: typeof entry.conversation_id === 'string' ? entry.conversation_id.trim() : '',
      model: model.slice(0, 120).trim(),
      role,
      roleWorker: isSwarmRoleWorker(name, { role: storedRole }),
      narratorRank: narratorRankOf(name, role),
      wakeMode: typeof entry.wake_mode === 'string' ? entry.wake_mode.slice(0, 64).trim() : '',
      ...(phase ? { phase } : {}),
      ...(desiredState ? { desiredState } : {}),
      waitSince: nonNegativeNumber(entry.wait_since),
      killed: Boolean(
        entry.killed ||
        (phase ?? '').toUpperCase() === 'KILLED' ||
        (desiredState ?? '').toUpperCase() === 'KILLED'
      )
    }
  }
  return { title, members }
}

/** Parses coordinator plan.json (<= 64 KB). */
export function parseSwarmPlan(text: string): SwarmPlan | null {
  const raw = parseBoundedJsonObject(text, SWARM_PLAN_MAX_BYTES)
  if (!raw) {
    return null
  }
  const goal = parseGoalObject(raw.goal)
  const tasks: Record<string, string> = {}
  if (isRecord(raw.tasks)) {
    let count = 0
    for (const [k, v] of Object.entries(raw.tasks)) {
      if (count >= 100) {
        break
      }
      const key = clampString(k, 80)
      const val = clampString(v, 200)
      if (key && val) {
        tasks[key] = val
        count += 1
      }
    }
  }
  const threads: SwarmPlanThread[] = []
  for (const item of recordList(raw.threads, 24)) {
    const title = clampString(item.title, 160)
    if (!title) {
      continue
    }
    threads.push({
      id: clampString(item.id, 40) || `t${threads.length}`,
      title,
      goal: clampString(item.goal, 300),
      tasks: Array.isArray(item.tasks)
        ? item.tasks
            .slice(0, 40)
            .map((t) => clampString(t, 80))
            .filter(Boolean)
        : []
    })
  }
  return { goal, tasks, threads }
}

/** Parses and strictly sanitizes view.json (<= 64 KB) for goal + workstream progress summary ONLY. */
export function parseSwarmViewSummary(
  text: string
): { ok: true; value: SwarmViewSummary } | { ok: false; error: 'too_large' | 'invalid' } {
  if (utf8ByteLength(text) > SWARM_VIEW_MAX_BYTES) {
    return { ok: false, error: 'too_large' }
  }
  const raw = parseBoundedJsonObject(text, SWARM_VIEW_MAX_BYTES)
  if (!raw) {
    return { ok: false, error: 'invalid' }
  }
  const workstreams: SwarmViewWorkstream[] = []
  for (const item of recordList(raw.workstreams, 40)) {
    const title = clampString(item.title, 160)
    if (!title) {
      continue
    }
    workstreams.push({
      title,
      state: WORKSTREAM_STATES.find((s) => s === item.state) ?? 'queued',
      owners: Array.isArray(item.owners)
        ? item.owners
            .slice(0, 8)
            .map((o) => clampString(o, 60))
            .filter(Boolean)
        : [],
      note: clampString(item.note, 300)
    })
  }
  return {
    ok: true,
    value: {
      goal: parseGoalObject(raw.goal),
      headline: clampString(raw.headline, 300),
      workstreams
    }
  }
}

export type SwarmProgressSummary = {
  done: number
  total: number
  percent: number
}

/** Derives task/workstream progress counts from view.json workstreams or plan.json tasks. */
export function computeSwarmProgress(
  snapshot: Pick<SwarmSnapshot, 'plan' | 'view'>
): SwarmProgressSummary | null {
  const workstreams = snapshot.view?.workstreams ?? []
  if (workstreams.length > 0) {
    const done = workstreams.filter((w) => w.state === 'done').length
    const total = workstreams.length
    return { done, total, percent: Math.round((done / total) * 100) }
  }
  const taskEntries = Object.values(snapshot.plan?.tasks ?? {})
  if (taskEntries.length > 0) {
    const done = taskEntries.filter((val) => DONE_TASK_RE.test(val.trim())).length
    const total = taskEntries.length
    return { done, total, percent: Math.round((done / total) * 100) }
  }
  return null
}
