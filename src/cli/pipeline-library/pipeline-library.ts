import type {
  PipelineEntry,
  PipelineLibraryListResult,
  PipelineRenderLaunchPromptResult,
  PipelineScope
} from '../../shared/pipeline-library/pipeline-library-types'
import { PIPELINE_SCOPES } from '../../shared/pipeline-library/pipeline-library-types'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentNonBlankRepeatedStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function stringFlag(ctx: HandlerContext, name: string): string | undefined {
  const value = ctx.flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function requireSlug(ctx: HandlerContext): string {
  const slug = stringFlag(ctx, 'slug')
  if (!slug) {
    throw new RuntimeClientError('invalid_arguments', 'Missing required pipeline <slug>.')
  }
  return slug
}

function isPipelineScope(value: string): value is PipelineScope {
  return PIPELINE_SCOPES.some((scope) => scope === value)
}

function parseScopeFlag(ctx: HandlerContext): PipelineScope | undefined {
  const raw = stringFlag(ctx, 'scope')
  if (!raw) {
    return undefined
  }
  if (!isPipelineScope(raw)) {
    throw new RuntimeClientError(
      'invalid_arguments',
      `Invalid --scope "${raw}". Expected one of: ${PIPELINE_SCOPES.join(', ')}.`
    )
  }
  return raw
}

function parseKeyValueFlags(values: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const item of values) {
    const eqIndex = item.indexOf('=')
    if (eqIndex <= 0) {
      throw new RuntimeClientError(
        'invalid_arguments',
        `Invalid --param "${item}". Expected key=value format.`
      )
    }
    const key = item.slice(0, eqIndex).trim()
    const value = item.slice(eqIndex + 1)
    if (!key) {
      throw new RuntimeClientError(
        'invalid_arguments',
        `Invalid --param "${item}". Parameter name cannot be empty.`
      )
    }
    out[key] = value
  }
  return out
}

function formatEntryLine(entry: PipelineEntry): string {
  const tokens =
    entry.state === 'active' ? `~${entry.estimatedIndexTokens} tok` : '0 tok (isolated)'
  return `  ${entry.slug} — ${entry.name} [${entry.scope}] (${entry.slots.length} slots, ${tokens})`
}

function formatListResult(result: PipelineLibraryListResult): string {
  const lines = [
    `Active (${result.counts.active}, ~${result.tokenBudget.activeEstimatedIndexTokens} index tokens):`,
    ...(result.active.length > 0 ? result.active.map(formatEntryLine) : ['  (none)']),
    `Pending review (${result.counts.staging}, 0 tokens):`,
    ...(result.staging.length > 0 ? result.staging.map(formatEntryLine) : ['  (none)']),
    `Disabled (${result.counts.disabled}, 0 tokens):`,
    ...(result.disabled.length > 0 ? result.disabled.map(formatEntryLine) : ['  (none)'])
  ]
  return lines.join('\n')
}

export const PIPELINE_LIBRARY_HANDLERS: Record<string, CommandHandler> = {
  'pipeline list': async (ctx) => {
    const query = stringFlag(ctx, 'query')
    const response = await ctx.client.call<PipelineLibraryListResult>(
      'pipelineLibrary.list',
      query ? { query } : {}
    )
    printResult(response, ctx.json, formatListResult)
  },

  'pipeline draft': async (ctx) => {
    const name = stringFlag(ctx, 'name')
    const body = stringFlag(ctx, 'body')
    if (!name || !body) {
      throw new RuntimeClientError(
        'invalid_arguments',
        'Both --name and --body are required to create a pipeline draft.'
      )
    }
    const slug = stringFlag(ctx, 'slug')
    const description = stringFlag(ctx, 'description')
    const scope = parseScopeFlag(ctx)
    const response = await ctx.client.call<PipelineEntry>('pipelineLibrary.createDraft', {
      name,
      body,
      ...(slug ? { slug } : {}),
      ...(description ? { description } : {}),
      ...(scope ? { scope } : {})
    })
    printResult(
      response,
      ctx.json,
      (entry) =>
        `Created staging draft "${entry.slug}" (${entry.slots.length} slots, 0 injected tokens).`
    )
  },

  'pipeline approve': async (ctx) => {
    const slug = requireSlug(ctx)
    const disabled = ctx.flags.get('disabled') === true
    const scope = parseScopeFlag(ctx)
    const response = await ctx.client.call<PipelineEntry>('pipelineLibrary.approveDraft', {
      slug,
      enabled: !disabled,
      ...(scope ? { scope } : {})
    })
    printResult(
      response,
      ctx.json,
      (entry) => `Approved "${entry.slug}" into ${entry.state} library.`
    )
  },

  'pipeline discard': async (ctx) => {
    const slug = requireSlug(ctx)
    const response = await ctx.client.call<{ slug: string; discarded: boolean }>(
      'pipelineLibrary.discardDraft',
      { slug }
    )
    printResult(response, ctx.json, (result) => `Discarded staging draft "${result.slug}".`)
  },

  'pipeline enable': async (ctx) => {
    const slug = requireSlug(ctx)
    const response = await ctx.client.call<PipelineEntry>('pipelineLibrary.setEnabled', {
      slug,
      enabled: true
    })
    printResult(response, ctx.json, (entry) => `Enabled pipeline "${entry.slug}".`)
  },

  'pipeline disable': async (ctx) => {
    const slug = requireSlug(ctx)
    const response = await ctx.client.call<PipelineEntry>('pipelineLibrary.setEnabled', {
      slug,
      enabled: false
    })
    printResult(
      response,
      ctx.json,
      (entry) => `Disabled pipeline "${entry.slug}" (0 injected tokens).`
    )
  },

  'pipeline delete': async (ctx) => {
    const slug = requireSlug(ctx)
    const response = await ctx.client.call<{
      slug: string
      deleted: boolean
      state: 'active' | 'disabled'
    }>('pipelineLibrary.deletePipeline', { slug })
    printResult(response, ctx.json, (result) => `Deleted pipeline "${result.slug}".`)
  },

  'pipeline render': async (ctx) => {
    const slug = requireSlug(ctx)
    const paramFlags = getPresentNonBlankRepeatedStringFlag(ctx.flags, 'param')
    const values = parseKeyValueFlags(paramFlags)
    const noRecord = ctx.flags.get('no-record') === true
    const response = await ctx.client.call<PipelineRenderLaunchPromptResult>(
      'pipelineLibrary.renderLaunchPrompt',
      {
        slug,
        values,
        recordUsage: !noRecord
      }
    )
    printResult(response, ctx.json, (result) => result.prompt)
  }
}
