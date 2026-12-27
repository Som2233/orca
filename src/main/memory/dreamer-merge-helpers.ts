// Shared formatting, LFU capacity capping, and workflow frontmatter helpers for Dreamer Steps 4-6 (SRC-33).
import type { BotMemoryHistoryRow } from '../../shared/bots/bot-memory-history'
import type { MemoryNoteKind } from '../../shared/memory/three-domain-memory-types'
import type { DomainMemoryHistoryEntry } from './domain-memory-history'
import type { ParsedInboxNote } from './dreamer-reconciler'

export const MAX_NEW_L3_LINES_PER_NIGHT = 6
export const WORKFLOW_VERIFIED_MIN_DISTINCT_ITEMS = 2
export const WORKFLOW_VERIFIED_MIN_SUCCESS = 3
export const EXTERNAL_UNVERIFIED_BANNER =
  '> [外部来源未核实] Entries below originate from external sources and cannot auto-promote to L3 or Skill.'

export type PlannedFileWrite = {
  scopeKey: string
  relativePath: string
  fullPath: string
  layer: 'l2' | 'l3'
  beforeContent: string | null
  afterContent: string
}

export function slugifyTopic(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'general'
}

export function extractWorkflowSlug(note: ParsedInboxNote): string {
  const titleMatch = /^#\s*(?:workflow[:\s-]*)?(.+)$/im.exec(note.note.body)
  if (titleMatch?.[1]) {
    return slugifyTopic(titleMatch[1])
  }
  const slugMatch = /workflow(?:[-_\s]+slug)?[:=]\s*([a-z0-9][a-z0-9._-]{1,63})/i.exec(
    note.note.body
  )
  if (slugMatch?.[1]) {
    return slugifyTopic(slugMatch[1])
  }
  return slugifyTopic(note.note.body.split('\n')[0] ?? 'workflow')
}

export function topicForKind(kind: MemoryNoteKind): string {
  switch (kind) {
    case 'pitfall':
      return 'pitfalls'
    case 'decision':
      return 'decisions'
    case 'preference':
      return 'preferences'
    case 'workflow-candidate':
      return 'workflows'
    case 'convention':
      return 'conventions'
  }
}

export function summarizeBullet(note: ParsedInboxNote): string {
  const firstLine = note.note.body
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'))
  const text = (firstLine ?? note.note.body.split('\n')[0] ?? '')
    .replace(/^[-*]\s*/, '')
    .trim()
    .slice(0, 180)
  const sourceTag =
    note.note.source.length > 0 ? ` (${note.note.source.slice(0, 2).join(', ')})` : ''
  return `- ${text}${sourceTag}`
}

export function toReaddHistoryRows(
  entries: readonly DomainMemoryHistoryEntry[]
): BotMemoryHistoryRow[] {
  return entries
    .filter((entry) => entry.kind === 'dreamer' && entry.removedIndexLines.length > 0)
    .map((entry) => ({
      id: entry.snapshotId,
      at: entry.createdAt,
      by: { kind: 'tidy-up' },
      change: {
        added: [],
        removed: entry.removedIndexLines.map((line) => ({ line, after: null }))
      },
      undoable: true
    }))
}

export function capLinesPreserveHeader(
  lines: string[],
  maxLines: number,
  lfuScores: ReadonlyMap<string, number>,
  scopePrefix: string
): { kept: string[]; removed: string[] } {
  if (lines.length <= maxLines) {
    return { kept: lines, removed: [] }
  }
  const pinnedOrHeader = new Set<number>()
  lines.forEach((line, idx) => {
    if (
      idx < 4 ||
      line.startsWith('#') ||
      line.startsWith('<!--') ||
      line.startsWith('>') ||
      line.includes('[pinned]')
    ) {
      pinnedOrHeader.add(idx)
    }
  })

  const removableIndices = lines
    .map((line, idx) => ({ line, idx }))
    .filter(({ idx, line }) => !pinnedOrHeader.has(idx) && line.trim().length > 0)
    .map(({ line, idx }) => {
      const linkMatch = /\[\[([^\]]+)\]\]/.exec(line)
      const lookupPath = linkMatch?.[1]
        ? `${scopePrefix}${linkMatch[1].replace(/\.md$/, '')}.md`.toLowerCase()
        : ''
      const score = lookupPath ? (lfuScores.get(lookupPath) ?? 0) : 0
      return { idx, line, score }
    })
    .sort((a, b) => a.score - b.score || a.idx - b.idx)

  const dropSet = new Set<number>()
  const removed: string[] = []
  let currentCount = lines.length
  for (const candidate of removableIndices) {
    if (currentCount <= maxLines) {
      break
    }
    dropSet.add(candidate.idx)
    removed.push(candidate.line)
    currentCount -= 1
  }
  const kept = lines.filter((_, idx) => !dropSet.has(idx))
  if (kept.length > maxLines) {
    const trimmed: string[] = []
    for (const line of kept) {
      if (trimmed.length < maxLines || line.includes('[pinned]')) {
        trimmed.push(line)
      } else {
        removed.push(line)
      }
    }
    return { kept: trimmed.slice(0, maxLines), removed }
  }
  return { kept, removed }
}

export type WorkflowMeta = {
  status: 'candidate' | 'verified' | 'skill'
  trigger: string
  roles: string[]
  projects: string[]
  evidence: string[]
  distinctItems: number
  success: number
  fail: number
  body: string
}

export function parseWorkflowPage(raw: string | null, slug: string): WorkflowMeta {
  const empty: WorkflowMeta = {
    status: 'candidate',
    trigger: `Workflow ${slug}`,
    roles: ['worker'],
    projects: [],
    evidence: [],
    distinctItems: 0,
    success: 0,
    fail: 0,
    body: `## Steps\n- Consolidated from verified workflow candidates for ${slug}.\n`
  }
  if (!raw) {
    return empty
  }
  const normalized = raw.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized)
  if (!match) {
    return { ...empty, body: normalized }
  }
  const fields = new Map<string, string>()
  for (const line of match[1]!.split('\n')) {
    const idx = line.indexOf(':')
    if (idx > 0) {
      fields.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim())
    }
  }
  const parseList = (key: string): string[] => {
    const val = fields.get(key) ?? ''
    const inner = val.startsWith('[') && val.endsWith(']') ? val.slice(1, -1) : val
    return inner
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean)
  }
  const rawStatus = fields.get('status')
  const status =
    rawStatus === 'skill' ? 'skill' : rawStatus === 'verified' ? 'verified' : 'candidate'
  return {
    status,
    trigger: (fields.get('trigger') ?? `Workflow ${slug}`).replace(/^['"]|['"]$/g, ''),
    roles: parseList('roles'),
    projects: parseList('projects'),
    evidence: parseList('evidence'),
    distinctItems: Number(fields.get('distinct_items') ?? '0') || 0,
    success: Number(fields.get('success') ?? '0') || 0,
    fail: Number(fields.get('fail') ?? '0') || 0,
    body: match[2]!.trim()
  }
}

export function serializeWorkflowPage(meta: WorkflowMeta, todayIso: string): string {
  const header = [
    '---',
    `status: ${meta.status}`,
    `trigger: "${meta.trigger.replace(/"/g, "'")}"`,
    `roles: [${meta.roles.join(', ')}]`,
    `projects: [${meta.projects.join(', ')}]`,
    `evidence: [${meta.evidence.join(', ')}]`,
    `distinct_items: ${meta.distinctItems}`,
    `success: ${meta.success}`,
    `fail: ${meta.fail}`,
    `last_used: ${todayIso}`,
    '---'
  ].join('\n')
  return `${header}\n${meta.body.trim()}\n`
}

export function extractDistinctItems(evidence: readonly string[]): number {
  const keys = new Set<string>()
  for (const entry of evidence) {
    if (entry.startsWith('item:') || entry.startsWith('dispatch:') || entry.startsWith('run:')) {
      keys.add(entry)
    }
  }
  return keys.size
}
