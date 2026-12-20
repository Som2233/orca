import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  DEFAULT_PIPELINE_SCOPE,
  PIPELINE_SCOPES,
  type PipelineLastStatus,
  type PipelineParameterSlot,
  type PipelineScope,
  type PipelineSourceProvenance
} from './pipeline-library-types'
import { extractPipelineParameterSlots } from './pipeline-slot-parser'

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g

export type ParsedPipelineSkillDocument = {
  name: string
  description: string
  scope: PipelineScope
  targetBots: string[]
  targetProjects: string[]
  slots: PipelineParameterSlot[]
  source?: PipelineSourceProvenance
  createdAt: string
  updatedAt: string
  usageCount: number
  lastUsedAt?: string
  lastStatus: PipelineLastStatus
  body: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPipelineScope(value: unknown): value is PipelineScope {
  return typeof value === 'string' && PIPELINE_SCOPES.some((scope) => scope === value)
}

export function estimatePipelineIndexTokens(name: string, description: string): number {
  const combined = `${name.trim()} ${description.trim()}`.trim()
  if (!combined) {
    return 0
  }
  const cjkMatches = combined.match(CJK_CHAR_RE)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const nonCjkLength = combined.length - cjkCount
  const cjkTokens = cjkCount * 1.5
  const latinTokens = nonCjkLength / 4
  return Math.max(1, Math.ceil(cjkTokens + latinTokens))
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
}

function asScope(value: unknown): PipelineScope {
  return isPipelineScope(value) ? value : DEFAULT_PIPELINE_SCOPE
}

function asLastStatus(value: unknown): PipelineLastStatus {
  if (value === 'succeeded' || value === 'failed' || value === 'idle') {
    return value
  }
  return 'idle'
}

function parseSlots(value: unknown): PipelineParameterSlot[] {
  if (!Array.isArray(value)) {
    return []
  }
  const out: PipelineParameterSlot[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const name = asString(item.name)
    if (!name) {
      continue
    }
    const defaultValue = typeof item.defaultValue === 'string' ? item.defaultValue : undefined
    const description = asString(item.description)
    out.push({
      name,
      required: item.required !== false,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(description !== undefined ? { description } : {})
    })
  }
  return out
}

function parseSource(value: unknown): PipelineSourceProvenance | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const kind = asString(value.kind)
  const refId = asString(value.refId)
  const title = asString(value.title)
  const createdAt = asString(value.createdAt)
  if (!kind && !refId && !title && !createdAt) {
    return undefined
  }
  return {
    ...(kind ? { kind } : {}),
    ...(refId ? { refId } : {}),
    ...(title ? { title } : {}),
    ...(createdAt ? { createdAt } : {})
  }
}

export function parsePipelineSkillMarkdown(
  raw: string,
  fallbackSlug: string,
  fallbackTimestamp = new Date(0).toISOString()
): ParsedPipelineSkillDocument {
  const normalized = raw.replace(/\r\n/g, '\n')
  const match = FRONTMATTER_BLOCK_RE.exec(normalized)
  let frontmatter: Record<string, unknown> = {}
  let body = normalized

  if (match) {
    body = normalized.slice(match[0].length).replace(/^\n+/, '')
    try {
      const parsed: unknown = parseYaml(match[1])
      if (isRecord(parsed)) {
        frontmatter = parsed
      }
    } catch {
      frontmatter = {}
    }
  }

  const name = asString(frontmatter.name) ?? fallbackSlug
  const description =
    typeof frontmatter.description === 'string' ? frontmatter.description.trim() : ''
  const declaredSlots = parseSlots(frontmatter.slots)
  const slots = extractPipelineParameterSlots(body, declaredSlots)
  const createdAt = asString(frontmatter.createdAt) ?? fallbackTimestamp
  const updatedAt = asString(frontmatter.updatedAt) ?? createdAt
  const rawUsageCount = frontmatter.usageCount
  const usageCount =
    typeof rawUsageCount === 'number' && Number.isFinite(rawUsageCount) && rawUsageCount >= 0
      ? Math.floor(rawUsageCount)
      : 0
  const lastUsedAt = asString(frontmatter.lastUsedAt)
  const source = parseSource(frontmatter.source)

  return {
    name,
    description,
    scope: asScope(frontmatter.scope),
    targetBots: asStringArray(frontmatter.targetBots),
    targetProjects: asStringArray(frontmatter.targetProjects),
    slots,
    ...(source ? { source } : {}),
    createdAt,
    updatedAt,
    usageCount,
    ...(lastUsedAt ? { lastUsedAt } : {}),
    lastStatus: asLastStatus(frontmatter.lastStatus),
    body
  }
}

export function serializePipelineSkillMarkdown(doc: ParsedPipelineSkillDocument): string {
  const frontmatter: Record<string, unknown> = {
    name: doc.name.trim(),
    description: doc.description.trim(),
    scope: doc.scope
  }
  if (doc.targetBots.length > 0) {
    frontmatter.targetBots = doc.targetBots
  }
  if (doc.targetProjects.length > 0) {
    frontmatter.targetProjects = doc.targetProjects
  }
  if (doc.slots.length > 0) {
    frontmatter.slots = doc.slots.map((slot) => ({
      name: slot.name,
      required: slot.required,
      ...(slot.defaultValue !== undefined && slot.defaultValue !== ''
        ? { defaultValue: slot.defaultValue }
        : {}),
      ...(slot.description !== undefined && slot.description.trim() !== ''
        ? { description: slot.description.trim() }
        : {})
    }))
  }
  if (doc.source) {
    frontmatter.source = doc.source
  }
  frontmatter.createdAt = doc.createdAt
  frontmatter.updatedAt = doc.updatedAt
  frontmatter.usageCount = doc.usageCount
  if (doc.lastUsedAt) {
    frontmatter.lastUsedAt = doc.lastUsedAt
  }
  frontmatter.lastStatus = doc.lastStatus

  const yamlBlock = stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd()
  const cleanBody = doc.body.replace(/\r\n/g, '\n').trim()
  return cleanBody ? `---\n${yamlBlock}\n---\n\n${cleanBody}\n` : `---\n${yamlBlock}\n---\n`
}
