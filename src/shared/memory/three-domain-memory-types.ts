/** Hard four-layer capacity quotas for universal three-domain memory (SSOT §3.2 / SRC-03). */
export const MEMORY_CAPACITY_LIMITS = {
  SCOPE_INDEX_MAX_LINES: 150,
  BOT_MEMORY_MAX_LINES: 200,
  SHARED_INDEX_MAX_LINES: 30,
  SCOPE_WIKI_MAX_PAGES: 20,
  SCOPE_WIKI_PAGE_MAX_LINES: 120,
  SHARED_CATEGORY_MAX_PAGES: 30,
  SHARED_PAGE_MAX_LINES: 150,
  INBOX_NOTE_MAX_LINES: 60,
  ARCHIVE_RETENTION_DAYS: 90,
  L3_INJECTION_MAX_TOKENS: 2000,
  TURN_DELTA_MAX_LINES: 20
} as const

export const MEMORY_NOTE_KINDS = [
  'convention',
  'pitfall',
  'decision',
  'preference',
  'workflow-candidate'
] as const
export type MemoryNoteKind = (typeof MEMORY_NOTE_KINDS)[number]

export const MEMORY_TRUST_LEVELS = ['internal', 'external'] as const
export type MemoryTrustLevel = (typeof MEMORY_TRUST_LEVELS)[number]

export const CONTEXT_BUNDLE_ROLES = ['primary', 'worker', 'verifier'] as const
export type ContextBundleRole = (typeof CONTEXT_BUNDLE_ROLES)[number]

export const WORKFLOW_ASSET_STATUSES = ['candidate', 'verified', 'skill'] as const
export type WorkflowAssetStatus = (typeof WORKFLOW_ASSET_STATUSES)[number]

export const DREAMER_MODES = ['observe', 'auto'] as const
export type DreamerMode = (typeof DREAMER_MODES)[number]

export const MEMORY_SCOPE_KINDS = ['account', 'project', 'repo', 'shared', 'custom'] as const
export type MemoryScopeKind = (typeof MEMORY_SCOPE_KINDS)[number]

export const SAFE_MEMORY_SCOPE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function isValidMemoryScopeKey(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.length > 0 &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !trimmed.includes('..') &&
    SAFE_MEMORY_SCOPE_KEY_PATTERN.test(trimmed)
  )
}

export type MemoryNote = {
  scope: string
  kind: MemoryNoteKind
  source: string[]
  trust: MemoryTrustLevel
  pinned: boolean
  expires?: string
  roles?: string[]
  body: string
}

export type ContextBundleFingerprints = {
  scope: string
  sharedIndex: string
}

export type ContextBundle = {
  roleView: ContextBundleRole
  scopeKey: string | null
  scopeRedlines: string | null
  scopeOverview?: string | null
  wikiPointers: string[]
  sharedWorkflowIndex: string | null
  deltaDiff?: string | null
  scopeContent: string | null
  sharedIndexContent: string | null
  fingerprints: ContextBundleFingerprints
  assembledAt: string
  estimatedTokens: number
  truncated: boolean
}

export type DreamReportDrop = {
  noteFile: string
  reason: string
}

export type DreamReportWorkflowTransition = {
  slug: string
  from: WorkflowAssetStatus
  to: WorkflowAssetStatus
  success: number
  fail: number
}

export type DreamReportNeedsYouItem = {
  kind: 'pinned_change' | 'external_promotion' | 'skill_script_promotion' | 'soul_suggestion'
  summary: string
  ref?: string
}

export type DreamReport = {
  batchId: string
  mode: DreamerMode
  stats: {
    processed: number
    merged: number
    dropped: number
    byScope: Record<string, number>
  }
  capacityWatermarks: {
    scopes: Record<string, { indexLines: number; wikiPages: number }>
    sharedIndexLines: number
  }
  drops: DreamReportDrop[]
  workflowTransitions: DreamReportWorkflowTransition[]
  needsYouItems: DreamReportNeedsYouItem[]
}

export type WorkflowAsset = {
  slug: string
  status: WorkflowAssetStatus
  trigger: string
  roles: string[]
  projects: string[]
  stepsMd: string
  step1CheckScript?: string
  evidence: string[]
  distinctItems: number
  success: number
  fail: number
  lastUsed?: string
}

export type MemoryHit = {
  ts: string
  path: string
  scope: string
  runId?: string
  actor: string
  used: boolean
}

export type MemoryShowResult = {
  scope: string
  resolvedPath: string
  relativePath: string
  legacyFallback: boolean
  exists: boolean
  content: string | null
  lineCount: number
}

export type MemorySearchMatch = {
  scope: string
  relativePath: string
  line: number
  text: string
}

export type MemorySearchResult = {
  scope: string
  query: string
  matches: MemorySearchMatch[]
  scannedFiles: number
  truncated: boolean
}

export type MemoryNoteResult = {
  scope: string
  notePath: string
  relativePath: string
  trust: MemoryTrustLevel
  taintedOverride: boolean
  source: string[]
  pinned: boolean
  lineCount: number
}

export type MemoryStatusResult = {
  scope: string
  memoryRoot: string
  limits: typeof MEMORY_CAPACITY_LIMITS
  scopeIndex: {
    exists: boolean
    legacyFallback: boolean
    lines: number
    maxLines: number
    overLimit: boolean
  }
  scopeWiki: {
    pages: number
    maxPages: number
    overLimit: boolean
  }
  sharedIndex: {
    exists: boolean
    lines: number
    maxLines: number
    overLimit: boolean
  }
  inbox: {
    scopeNotes: number
    sharedNotes: number
    pinnedNotes: number
  }
  lastDreamAt: string | null
  dreamerLock: {
    present: boolean
    pid: number | null
    startedAt: string | null
    heartbeat: string | null
  }
}

const CJK_CHAR_PATTERN =
  /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]/g

const UTF8_ENCODER = new TextEncoder()

/** CJK-safe token estimator matching SSOT §2.5: Math.ceil(cjkChars * 1.5 + nonCjkUtf8Bytes / 3). */
export function estimateCjkSafeTokens(text: string): number {
  if (!text) {
    return 0
  }
  const cjkMatches = text.match(CJK_CHAR_PATTERN)
  const cjkChars = cjkMatches ? cjkMatches.length : 0
  const nonCjk = cjkChars > 0 ? text.replace(CJK_CHAR_PATTERN, '') : text
  const nonCjkUtf8Bytes = UTF8_ENCODER.encode(nonCjk).byteLength
  return Math.ceil(cjkChars * 1.5 + nonCjkUtf8Bytes / 3)
}

export {
  ContextBundleRoleSchema,
  ContextBundleSchema,
  DreamerModeSchema,
  DreamReportSchema,
  MemoryHitSchema,
  MemoryNoteKindSchema,
  MemoryNoteSchema,
  MemoryScopeKeySchema,
  MemoryTrustLevelSchema,
  WorkflowAssetSchema,
  WorkflowAssetStatusSchema
} from './three-domain-memory-schemas'
