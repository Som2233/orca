// Compact shared data contracts for the Antigravity in-chat Swarm progress & member status view.

export type SwarmTarget = {
  kind: 'session'
  sessionId: string
}

export type SwarmMemberStatus = 'working' | 'waiting' | 'stopped' | 'killed'

export type SwarmAttentionKind = 'error' | 'quota' | 'stuck' | 'approval'

export type SwarmFailureReasonCode = 'model_error' | 'step_failed'

export type SwarmMemberFailure = {
  kind: 'error' | 'quota'
  text: string
  reasonCode?: SwarmFailureReasonCode
}

export type SwarmAttentionItem = {
  id: string
  kind: SwarmAttentionKind
  member: string
  conversationId: string
  detail: string
  reasonCode?: SwarmFailureReasonCode
  since?: number
}

export type SwarmSourceAnchor = {
  backend: string
  swarmId: string
  db: string
  isLocal: boolean
}

export type SwarmPlanGoal = {
  title: string
  line: string
}

export type SwarmPlanThread = {
  id: string
  title: string
  goal: string
  tasks: string[]
}

export type SwarmPlan = {
  goal: SwarmPlanGoal | null
  tasks: Record<string, string>
  threads: SwarmPlanThread[]
}

export type SwarmViewWorkstreamState =
  | 'active'
  | 'blocked'
  | 'review'
  | 'queued'
  | 'done'
  | 'failed'

export type SwarmViewWorkstream = {
  title: string
  state: SwarmViewWorkstreamState
  owners: string[]
  note: string
}

export type SwarmViewSummary = {
  goal: SwarmPlanGoal | null
  headline: string
  workstreams: SwarmViewWorkstream[]
}

export type SwarmMember = {
  name: string
  conversationId: string
  model: string
  role: string
  roleWorker: boolean
  wakeMode: string
  status: SwarmMemberStatus
  killed: boolean
  waitSince: number
  approvalPending?: boolean
  background?: boolean
  replied: boolean
  replyAsk: string
  failure: SwarmMemberFailure | null
  transcriptMtime: number
}

export type SwarmSnapshot = {
  id: string
  title: string
  sourceAnchor: SwarmSourceAnchor
  etag: string
  members: SwarmMember[]
  plan: SwarmPlan | null
  view: SwarmViewSummary | null
  viewError: '' | 'invalid' | 'too_large'
  systemAttention: SwarmAttentionItem[]
}

export type AntigravitySwarmReadError = 'session_not_found' | 'unsupported_location' | 'unavailable'

export type AntigravitySwarmReadResult =
  | { ok: true; status: 'none' }
  | { ok: true; status: 'unchanged'; etag: string }
  | { ok: true; status: 'snapshot'; etag: string; snapshot: SwarmSnapshot }
  | { ok: false; error: AntigravitySwarmReadError }

export type AntigravitySwarmStreamEvent =
  | { type: 'none' }
  | { type: 'snapshot'; etag: string; snapshot: SwarmSnapshot }
  | { type: 'error'; reason: AntigravitySwarmReadError }
  | { type: 'end' }
