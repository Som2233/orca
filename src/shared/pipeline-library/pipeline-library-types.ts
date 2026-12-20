export type PipelineScope = 'primary-bot' | 'specific-bots' | 'project' | 'global'

export type PipelineState = 'staging' | 'active' | 'disabled'

export type PipelineLastStatus = 'idle' | 'succeeded' | 'failed'

export type PipelineParameterSlot = {
  name: string
  required: boolean
  defaultValue?: string
  description?: string
}

export type PipelineSourceProvenance = {
  kind?: string
  refId?: string
  title?: string
  createdAt?: string
}

export type PipelineDetectedLocalPath = {
  rawPath: string
  line: number
  start: number
  end: number
  suggestedSlot: string
}

export type PipelineSopStep = {
  index: number
  title: string
  content: string
}

export type PipelineEntry = {
  slug: string
  name: string
  description: string
  state: PipelineState
  scope: PipelineScope
  targetBots: string[]
  targetProjects: string[]
  slots: PipelineParameterSlot[]
  body: string
  rawMarkdown: string
  skillFilePath: string
  directoryPath: string
  estimatedIndexTokens: number
  /** Active pipelines contribute their index tokens; staging and disabled pipelines inject 0 tokens. */
  activeIndexTokens: number
  detectedLocalPaths: PipelineDetectedLocalPath[]
  source?: PipelineSourceProvenance
  createdAt: string
  updatedAt: string
  usageCount: number
  lastUsedAt?: string
  lastStatus: PipelineLastStatus
}

export type PipelineLibraryCounts = {
  staging: number
  active: number
  disabled: number
  total: number
}

export type PipelineLibraryTokenBudget = {
  activeEstimatedIndexTokens: number
  /** Drafts in staging are physically isolated from active skill discovery (0 tokens). */
  stagingInjectedTokens: 0
  /** Disabled pipelines are physically isolated from active skill discovery (0 tokens). */
  disabledInjectedTokens: 0
  /** Reference estimate of tokens saved by keeping disabled pipelines isolated. */
  disabledSavedTokens: number
}

export type PipelineLibraryListResult = {
  staging: PipelineEntry[]
  active: PipelineEntry[]
  disabled: PipelineEntry[]
  counts: PipelineLibraryCounts
  tokenBudget: PipelineLibraryTokenBudget
}

export type PipelineCreateDraftInput = {
  slug?: string
  name: string
  description?: string
  body: string
  scope?: PipelineScope
  targetBots?: string[]
  targetProjects?: string[]
  slots?: PipelineParameterSlot[]
  source?: PipelineSourceProvenance
}

export type PipelineUpdateDraftInput = {
  slug: string
  name?: string
  description?: string
  body?: string
  scope?: PipelineScope
  targetBots?: string[]
  targetProjects?: string[]
  slots?: PipelineParameterSlot[]
}

export type PipelineApproveDraftInput = {
  slug: string
  enabled?: boolean
  name?: string
  description?: string
  body?: string
  scope?: PipelineScope
  targetBots?: string[]
  targetProjects?: string[]
  slots?: PipelineParameterSlot[]
}

export type PipelineSetEnabledInput = {
  slug: string
  enabled: boolean
}

export type PipelineRenderLaunchPromptInput = {
  slug: string
  values?: Record<string, string | undefined>
  recordUsage?: boolean
  status?: Exclude<PipelineLastStatus, 'idle'>
}

export type PipelineRenderLaunchPromptResult = {
  slug: string
  name: string
  prompt: string
  resolvedValues: Record<string, string>
  usedDefaults: string[]
  entry: PipelineEntry
}

export const PIPELINE_SCOPES: readonly PipelineScope[] = [
  'primary-bot',
  'specific-bots',
  'project',
  'global'
]

export const DEFAULT_PIPELINE_SCOPE: PipelineScope = 'primary-bot'
