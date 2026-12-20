import {
  DEFAULT_PIPELINE_SCOPE,
  type PipelineApproveDraftInput,
  type PipelineCreateDraftInput,
  type PipelineEntry,
  type PipelineLibraryListResult,
  type PipelineRenderLaunchPromptInput,
  type PipelineRenderLaunchPromptResult,
  type PipelineSetEnabledInput,
  type PipelineState,
  type PipelineUpdateDraftInput
} from '../../shared/pipeline-library/pipeline-library-types'
import type { ParsedPipelineSkillDocument } from '../../shared/pipeline-library/pipeline-frontmatter'
import { extractPipelineParameterSlots } from '../../shared/pipeline-library/pipeline-slot-parser'
import { renderPipelineLaunchPrompt } from '../../shared/pipeline-library/pipeline-launch-prompt'
import {
  assertSafePipelineSlug,
  normalizePipelineSlug
} from '../../shared/pipeline-library/pipeline-slug'
import {
  resolvePipelineLibraryRoots,
  resolvePipelinePackageDir,
  type PipelineLibraryRootOptions,
  type ResolvedPipelineLibraryRoots
} from './pipeline-library-paths'
import {
  ensureSafeStateRoot,
  matchesPipelineQuery,
  movePipelineDirectorySafely,
  pipelinePackageExistsSafely,
  readPipelineEntry,
  removePipelineDirectorySafely,
  scanPipelineState,
  writePipelineEntry
} from './pipeline-library-fs'

export type PipelineLibraryStoreOptions = PipelineLibraryRootOptions & {
  now?: () => Date
  onActiveLibraryMutated?: (activeEntries: readonly PipelineEntry[]) => void | Promise<void>
}

export class PipelineLibraryStore {
  readonly roots: ResolvedPipelineLibraryRoots
  private readonly now: () => Date
  private readonly onActiveLibraryMutated:
    | ((activeEntries: readonly PipelineEntry[]) => void | Promise<void>)
    | undefined

  constructor(options: PipelineLibraryStoreOptions = {}) {
    this.roots = resolvePipelineLibraryRoots(options)
    this.now = options.now ?? (() => new Date())
    this.onActiveLibraryMutated = options.onActiveLibraryMutated
  }

  private async notifyActiveLibraryMutated(): Promise<void> {
    if (!this.onActiveLibraryMutated) {
      return
    }
    const activeEntries = await scanPipelineState(this.roots, 'active')
    await this.onActiveLibraryMutated(activeEntries)
  }

  private async allocateUniqueSlug(preferred: string): Promise<string> {
    const base = normalizePipelineSlug(preferred)
    for (let suffix = 1; suffix < 1000; suffix += 1) {
      const truncatedBase = base.slice(0, 58).replace(/-+$/, '') || 'pipeline'
      const candidate = suffix === 1 ? base : `${truncatedBase}-${suffix}`
      const [inStaging, inActive, inDisabled] = await Promise.all([
        pipelinePackageExistsSafely(this.roots, 'staging', candidate),
        pipelinePackageExistsSafely(this.roots, 'active', candidate),
        pipelinePackageExistsSafely(this.roots, 'disabled', candidate)
      ])
      if (!inStaging && !inActive && !inDisabled) {
        return candidate
      }
    }
    throw new Error(`Unable to allocate unique slug for "${preferred}".`)
  }

  async list(options: { query?: string } = {}): Promise<PipelineLibraryListResult> {
    const [allStaging, allActive, allDisabled] = await Promise.all([
      scanPipelineState(this.roots, 'staging'),
      scanPipelineState(this.roots, 'active'),
      scanPipelineState(this.roots, 'disabled')
    ])

    const query = options.query ?? ''
    const filter = (items: PipelineEntry[]) =>
      query ? items.filter((entry) => matchesPipelineQuery(entry, query)) : items

    return {
      staging: filter(allStaging),
      active: filter(allActive),
      disabled: filter(allDisabled),
      counts: {
        staging: allStaging.length,
        active: allActive.length,
        disabled: allDisabled.length,
        total: allStaging.length + allActive.length + allDisabled.length
      },
      tokenBudget: {
        activeEstimatedIndexTokens: allActive.reduce((sum, e) => sum + e.estimatedIndexTokens, 0),
        stagingInjectedTokens: 0,
        disabledInjectedTokens: 0,
        disabledSavedTokens: allDisabled.reduce((sum, e) => sum + e.estimatedIndexTokens, 0)
      }
    }
  }

  async createDraft(input: PipelineCreateDraftInput): Promise<PipelineEntry> {
    const name = input.name.trim()
    if (!name) {
      throw new Error('Pipeline draft name is required.')
    }
    const slug =
      input.slug !== undefined
        ? await this.allocateUniqueSlug(assertSafePipelineSlug(input.slug))
        : await this.allocateUniqueSlug(name)
    const nowIso = this.now().toISOString()
    const body = input.body.replace(/\r\n/g, '\n')
    const doc: ParsedPipelineSkillDocument = {
      name,
      description: (input.description ?? '').trim(),
      scope: input.scope ?? DEFAULT_PIPELINE_SCOPE,
      targetBots: input.targetBots ?? [],
      targetProjects: input.targetProjects ?? [],
      slots: extractPipelineParameterSlots(body, input.slots ?? []),
      ...(input.source ? { source: input.source } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
      usageCount: 0,
      lastStatus: 'idle',
      body
    }
    return writePipelineEntry(this.roots, 'staging', slug, doc)
  }

  private buildUpdatedDoc(
    existing: PipelineEntry,
    patch: Omit<PipelineUpdateDraftInput, 'slug'>
  ): ParsedPipelineSkillDocument {
    const nextBody = patch.body !== undefined ? patch.body.replace(/\r\n/g, '\n') : existing.body
    return {
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      description:
        patch.description !== undefined ? patch.description.trim() : existing.description,
      scope: patch.scope ?? existing.scope,
      targetBots: patch.targetBots ?? existing.targetBots,
      targetProjects: patch.targetProjects ?? existing.targetProjects,
      slots: extractPipelineParameterSlots(nextBody, patch.slots ?? existing.slots),
      ...(existing.source ? { source: existing.source } : {}),
      createdAt: existing.createdAt,
      updatedAt: this.now().toISOString(),
      usageCount: existing.usageCount,
      ...(existing.lastUsedAt ? { lastUsedAt: existing.lastUsedAt } : {}),
      lastStatus: existing.lastStatus,
      body: nextBody
    }
  }

  async updateDraft(input: PipelineUpdateDraftInput): Promise<PipelineEntry> {
    const safeSlug = assertSafePipelineSlug(input.slug)
    const existing = await readPipelineEntry(this.roots, 'staging', safeSlug)
    if (!existing) {
      throw new Error(`Staging draft "${safeSlug}" was not found.`)
    }
    const updated = await writePipelineEntry(
      this.roots,
      'staging',
      safeSlug,
      this.buildUpdatedDoc(existing, input)
    )
    await this.notifyActiveLibraryMutated()
    return updated
  }

  async approveDraft(input: PipelineApproveDraftInput): Promise<PipelineEntry> {
    const safeSlug = assertSafePipelineSlug(input.slug)
    const existing = await readPipelineEntry(this.roots, 'staging', safeSlug)
    if (!existing) {
      throw new Error(`Staging draft "${safeSlug}" was not found.`)
    }

    const targetState: PipelineState = input.enabled === false ? 'disabled' : 'active'
    const [activeExists, disabledExists] = await Promise.all([
      pipelinePackageExistsSafely(this.roots, 'active', safeSlug),
      pipelinePackageExistsSafely(this.roots, 'disabled', safeSlug)
    ])
    if (activeExists || disabledExists) {
      throw new Error(`A published pipeline named "${safeSlug}" already exists.`)
    }

    await writePipelineEntry(this.roots, 'staging', safeSlug, this.buildUpdatedDoc(existing, input))
    const sourceDir = resolvePipelinePackageDir(this.roots, 'staging', safeSlug)
    const targetDir = resolvePipelinePackageDir(this.roots, targetState, safeSlug)
    await ensureSafeStateRoot(this.roots, targetState)
    await movePipelineDirectorySafely(sourceDir, targetDir)

    await this.notifyActiveLibraryMutated()
    const approved = await readPipelineEntry(this.roots, targetState, safeSlug)
    if (!approved) {
      throw new Error(`Failed to load approved pipeline "${safeSlug}".`)
    }
    return approved
  }

  async discardDraft(slug: string): Promise<{ slug: string; discarded: boolean }> {
    const safeSlug = assertSafePipelineSlug(slug)
    const removed = await removePipelineDirectorySafely(this.roots, 'staging', safeSlug)
    if (!removed) {
      throw new Error(`Staging draft "${safeSlug}" was not found.`)
    }
    return { slug: safeSlug, discarded: true }
  }

  async setEnabled(input: PipelineSetEnabledInput): Promise<PipelineEntry> {
    const safeSlug = assertSafePipelineSlug(input.slug)
    const targetState: PipelineState = input.enabled ? 'active' : 'disabled'
    const sourceState: PipelineState = input.enabled ? 'disabled' : 'active'
    const [activeEntry, disabledEntry, sourceExists] = await Promise.all([
      readPipelineEntry(this.roots, 'active', safeSlug),
      readPipelineEntry(this.roots, 'disabled', safeSlug),
      pipelinePackageExistsSafely(this.roots, sourceState, safeSlug)
    ])

    const alreadyInTarget = input.enabled ? activeEntry : disabledEntry
    if (alreadyInTarget) {
      // Remove any leftover dual-state copy in the opposite state directory so disk and UI stay consistent.
      if (sourceExists) {
        await removePipelineDirectorySafely(this.roots, sourceState, safeSlug)
        await this.notifyActiveLibraryMutated()
      }
      return alreadyInTarget
    }
    if (!(input.enabled ? disabledEntry : activeEntry)) {
      throw new Error(`Pipeline "${safeSlug}" was not found in the library.`)
    }

    const sourceDir = resolvePipelinePackageDir(this.roots, sourceState, safeSlug)
    const targetDir = resolvePipelinePackageDir(this.roots, targetState, safeSlug)
    await ensureSafeStateRoot(this.roots, targetState)
    await movePipelineDirectorySafely(sourceDir, targetDir)
    await this.notifyActiveLibraryMutated()

    const moved = await readPipelineEntry(this.roots, targetState, safeSlug)
    if (!moved) {
      throw new Error(`Failed to move pipeline "${safeSlug}" to ${targetState}.`)
    }
    return moved
  }

  async deletePipeline(
    slug: string
  ): Promise<{ slug: string; deleted: boolean; state: 'active' | 'disabled' }> {
    const safeSlug = assertSafePipelineSlug(slug)
    const [activeRemoved, disabledRemoved] = await Promise.all([
      removePipelineDirectorySafely(this.roots, 'active', safeSlug),
      removePipelineDirectorySafely(this.roots, 'disabled', safeSlug)
    ])
    if (!activeRemoved && !disabledRemoved) {
      throw new Error(`Pipeline "${safeSlug}" was not found in the library.`)
    }
    await this.notifyActiveLibraryMutated()
    return { slug: safeSlug, deleted: true, state: activeRemoved ? 'active' : 'disabled' }
  }

  async renderLaunchPrompt(
    input: PipelineRenderLaunchPromptInput
  ): Promise<PipelineRenderLaunchPromptResult> {
    const safeSlug = assertSafePipelineSlug(input.slug)
    const entry =
      (await readPipelineEntry(this.roots, 'active', safeSlug)) ??
      (await readPipelineEntry(this.roots, 'disabled', safeSlug))
    if (!entry) {
      throw new Error(`Pipeline "${safeSlug}" was not found in the library.`)
    }

    const rendered = renderPipelineLaunchPrompt(entry, input.values ?? {})
    let updatedEntry = entry

    if (input.recordUsage !== false) {
      const nowIso = this.now().toISOString()
      updatedEntry = await writePipelineEntry(this.roots, entry.state, safeSlug, {
        name: entry.name,
        description: entry.description,
        scope: entry.scope,
        targetBots: entry.targetBots,
        targetProjects: entry.targetProjects,
        slots: entry.slots,
        ...(entry.source ? { source: entry.source } : {}),
        createdAt: entry.createdAt,
        updatedAt: nowIso,
        usageCount: entry.usageCount + 1,
        lastUsedAt: nowIso,
        lastStatus: input.status ?? 'succeeded',
        body: entry.body
      })
    }

    return {
      slug: updatedEntry.slug,
      name: updatedEntry.name,
      prompt: rendered.prompt,
      resolvedValues: rendered.resolvedValues,
      usedDefaults: rendered.usedDefaults,
      entry: updatedEntry
    }
  }
}
