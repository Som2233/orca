import type { PipelineEntry } from './pipeline-library-types'
import {
  extractPipelineParameterSlots,
  findPipelinePlaceholderMatches
} from './pipeline-slot-parser'

export class MissingPipelineParametersError extends Error {
  readonly missingSlots: readonly string[]

  constructor(missingSlots: readonly string[]) {
    super(`Missing required pipeline parameters: ${missingSlots.join(', ')}`)
    this.name = 'MissingPipelineParametersError'
    this.missingSlots = missingSlots
  }
}

export type RenderedPipelineLaunchPrompt = {
  prompt: string
  resolvedValues: Record<string, string>
  usedDefaults: string[]
}

export function renderPipelineLaunchPrompt(
  entry: Pick<PipelineEntry, 'slug' | 'name' | 'description' | 'body' | 'slots'>,
  values: Record<string, string | undefined> = {}
): RenderedPipelineLaunchPrompt {
  const effectiveSlots =
    entry.slots.length > 0 ? entry.slots : extractPipelineParameterSlots(entry.body)
  const resolvedValues: Record<string, string> = {}
  const usedDefaults: string[] = []
  const missing: string[] = []

  for (const slot of effectiveSlots) {
    const provided = values[slot.name]
    const trimmedProvided = typeof provided === 'string' ? provided.trim() : ''
    if (trimmedProvided) {
      resolvedValues[slot.name] = trimmedProvided
      continue
    }
    const trimmedDefault = typeof slot.defaultValue === 'string' ? slot.defaultValue.trim() : ''
    if (trimmedDefault) {
      resolvedValues[slot.name] = trimmedDefault
      usedDefaults.push(slot.name)
      continue
    }
    if (slot.required) {
      missing.push(slot.name)
    } else {
      resolvedValues[slot.name] = ''
    }
  }

  if (missing.length > 0) {
    throw new MissingPipelineParametersError(missing)
  }

  const normalizedBody = entry.body.replace(/\r\n/g, '\n')
  const matches = findPipelinePlaceholderMatches(normalizedBody)
  let renderedBody = ''
  let cursor = 0

  for (const match of matches) {
    if (match.start < cursor) {
      continue
    }
    if (!Object.hasOwn(resolvedValues, match.name)) {
      continue
    }
    renderedBody += normalizedBody.slice(cursor, match.start)
    renderedBody += resolvedValues[match.name]
    cursor = match.end
  }
  renderedBody += normalizedBody.slice(cursor)

  const headerLines = [`# Pipeline: ${entry.name}`]
  if (entry.description.trim()) {
    headerLines.push(entry.description.trim())
  }
  if (effectiveSlots.length > 0) {
    headerLines.push('')
    headerLines.push('## Parameters')
    for (const slot of effectiveSlots) {
      headerLines.push(`- ${slot.name}: ${resolvedValues[slot.name] ?? ''}`)
    }
  }
  headerLines.push('')
  headerLines.push('## Steps')
  headerLines.push(renderedBody.trim())

  return {
    prompt: `${headerLines.join('\n').trim()}\n`,
    resolvedValues,
    usedDefaults
  }
}
