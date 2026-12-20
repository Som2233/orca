import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import type {
  PipelineEntry,
  PipelineLibraryListResult
} from '../../shared/pipeline-library/pipeline-library-types'
import { PIPELINE_LIBRARY_HANDLERS } from './pipeline-library'

function makeEntry(overrides: Partial<PipelineEntry> = {}): PipelineEntry {
  return {
    slug: 'release-check',
    name: 'Release Check',
    description: 'Run release checklist',
    state: 'active',
    scope: 'primary-bot',
    targetBots: [],
    targetProjects: [],
    slots: [{ name: 'target_env', required: true }],
    body: 'Deploy to [target_env].',
    rawMarkdown: 'Deploy to [target_env].',
    skillFilePath: '/tmp/pipelines/release-check/SKILL.md',
    directoryPath: '/tmp/pipelines/release-check',
    estimatedIndexTokens: 8,
    activeIndexTokens: 8,
    detectedLocalPaths: [],
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    usageCount: 0,
    lastStatus: 'idle',
    ...overrides
  }
}

function makeCtx(
  flags: Record<string, string | boolean>,
  callImpl: ReturnType<typeof vi.fn>,
  json = false
): HandlerContext {
  const ctx: Pick<HandlerContext, 'flags' | 'json'> & { client: { call: typeof callImpl } } = {
    flags: new Map(Object.entries(flags)),
    json,
    client: {
      call: callImpl
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pipeline-library CLI handlers read only flags, json, and client.call.
  return ctx as unknown as HandlerContext
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CLI pipeline-library handlers', () => {
  it('calls pipelineLibrary.list and formats output', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const listResult: PipelineLibraryListResult = {
      active: [makeEntry()],
      staging: [],
      disabled: [],
      counts: { active: 1, staging: 0, disabled: 0, total: 1 },
      tokenBudget: {
        activeEstimatedIndexTokens: 8,
        stagingInjectedTokens: 0,
        disabledInjectedTokens: 0,
        disabledSavedTokens: 0
      }
    }
    const call = vi.fn(async () => ({ ok: true as const, id: '1', result: listResult }))
    await PIPELINE_LIBRARY_HANDLERS['pipeline list'](makeCtx({ query: 'release' }, call))

    expect(call).toHaveBeenCalledWith('pipelineLibrary.list', { query: 'release' })
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('release-check — Release Check'))
  })

  it('validates flags and dispatches draft, approve, discard, enable, disable, delete, and render', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async (method: string) => {
      if (method === 'pipelineLibrary.discardDraft') {
        return { ok: true as const, id: '1', result: { slug: 'release-check', discarded: true } }
      }
      if (method === 'pipelineLibrary.deletePipeline') {
        return {
          ok: true as const,
          id: '1',
          result: { slug: 'release-check', deleted: true, state: 'active' }
        }
      }
      if (method === 'pipelineLibrary.renderLaunchPrompt') {
        return {
          ok: true as const,
          id: '1',
          result: {
            slug: 'release-check',
            name: 'Release Check',
            prompt: '# Pipeline: Release Check\nDeploy to prod.',
            resolvedValues: { target_env: 'prod' },
            usedDefaults: [],
            entry: makeEntry()
          }
        }
      }
      return {
        ok: true as const,
        id: '1',
        result: makeEntry({
          state: method === 'pipelineLibrary.createDraft' ? 'staging' : 'active'
        })
      }
    })

    await expect(
      PIPELINE_LIBRARY_HANDLERS['pipeline draft'](makeCtx({ name: 'Only name' }, call))
    ).rejects.toThrow(/--name and --body/)

    await expect(
      PIPELINE_LIBRARY_HANDLERS['pipeline draft'](
        makeCtx({ name: 'Bad scope', body: 'Do work', scope: 'invalid-scope' }, call)
      )
    ).rejects.toThrow(/Invalid --scope/)

    await PIPELINE_LIBRARY_HANDLERS['pipeline draft'](
      makeCtx(
        {
          slug: 'release-check',
          name: 'Release Check',
          body: 'Deploy to [target_env].',
          description: 'Run release checklist',
          scope: 'global'
        },
        call
      )
    )
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.createDraft', {
      slug: 'release-check',
      name: 'Release Check',
      body: 'Deploy to [target_env].',
      description: 'Run release checklist',
      scope: 'global'
    })

    await PIPELINE_LIBRARY_HANDLERS['pipeline approve'](
      makeCtx({ slug: 'release-check', disabled: true, scope: 'project' }, call)
    )
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.approveDraft', {
      slug: 'release-check',
      enabled: false,
      scope: 'project'
    })

    await PIPELINE_LIBRARY_HANDLERS['pipeline discard'](makeCtx({ slug: 'release-check' }, call))
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.discardDraft', { slug: 'release-check' })

    await PIPELINE_LIBRARY_HANDLERS['pipeline enable'](makeCtx({ slug: 'release-check' }, call))
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.setEnabled', {
      slug: 'release-check',
      enabled: true
    })

    await PIPELINE_LIBRARY_HANDLERS['pipeline disable'](makeCtx({ slug: 'release-check' }, call))
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.setEnabled', {
      slug: 'release-check',
      enabled: false
    })

    await PIPELINE_LIBRARY_HANDLERS['pipeline delete'](makeCtx({ slug: 'release-check' }, call))
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.deletePipeline', {
      slug: 'release-check'
    })

    await expect(
      PIPELINE_LIBRARY_HANDLERS['pipeline render'](
        makeCtx({ slug: 'release-check', param: 'missing-equals' }, call)
      )
    ).rejects.toThrow(/key=value/)

    await PIPELINE_LIBRARY_HANDLERS['pipeline render'](
      makeCtx(
        {
          slug: 'release-check',
          param: ['target_env=prod', 'region=us-east'].join(REPEATED_FLAG_SEPARATOR),
          'no-record': true
        },
        call
      )
    )
    expect(call).toHaveBeenLastCalledWith('pipelineLibrary.renderLaunchPrompt', {
      slug: 'release-check',
      values: { target_env: 'prod', region: 'us-east' },
      recordUsage: false
    })
    expect(logSpy).toHaveBeenLastCalledWith('# Pipeline: Release Check\nDeploy to prod.')
  })
})
