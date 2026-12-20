// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  PipelineEntry,
  PipelineLibraryListResult
} from '../../../../shared/pipeline-library/pipeline-library-types'
import { estimatePipelineIndexTokens } from '../../../../shared/pipeline-library/pipeline-frontmatter'
import {
  detectLocalAbsolutePaths,
  extractPipelineParameterSlots
} from '../../../../shared/pipeline-library/pipeline-slot-parser'
import { renderPipelineLaunchPrompt } from '../../../../shared/pipeline-library/pipeline-launch-prompt'
import type { PipelineLibraryClient } from '@/runtime/pipeline-library/pipeline-library-client'
import { PipelineLibraryDrawer } from './PipelineLibraryDrawer'

afterEach(cleanup)

function makeEntry(
  overrides: Partial<PipelineEntry> & Pick<PipelineEntry, 'slug' | 'name' | 'state'>
): PipelineEntry {
  const body = overrides.body ?? '## Run\nExecute [target_repo] on [branch_name].'
  const description = overrides.description ?? 'Automated verification pipeline'
  const estimatedIndexTokens = estimatePipelineIndexTokens(overrides.name, description)
  const slots = overrides.slots ?? extractPipelineParameterSlots(body)
  return {
    slug: overrides.slug,
    name: overrides.name,
    description,
    state: overrides.state,
    scope: overrides.scope ?? 'primary-bot',
    targetBots: overrides.targetBots ?? [],
    targetProjects: overrides.targetProjects ?? [],
    slots,
    body,
    rawMarkdown: body,
    skillFilePath: `/tmp/pipelines/${overrides.slug}/SKILL.md`,
    directoryPath: `/tmp/pipelines/${overrides.slug}`,
    estimatedIndexTokens,
    activeIndexTokens: overrides.state === 'active' ? estimatedIndexTokens : 0,
    detectedLocalPaths: detectLocalAbsolutePaths(body),
    ...(overrides.source ? { source: overrides.source } : {}),
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    usageCount: overrides.usageCount ?? 0,
    ...(overrides.lastUsedAt ? { lastUsedAt: overrides.lastUsedAt } : {}),
    lastStatus: overrides.lastStatus ?? 'idle'
  }
}

function createFakeClient(initial: {
  staging?: PipelineEntry[]
  active?: PipelineEntry[]
  disabled?: PipelineEntry[]
}) {
  let staging = [...(initial.staging ?? [])]
  let active = [...(initial.active ?? [])]
  let disabled = [...(initial.disabled ?? [])]

  const buildList = (): PipelineLibraryListResult => ({
    staging: [...staging],
    active: [...active],
    disabled: [...disabled],
    counts: {
      staging: staging.length,
      active: active.length,
      disabled: disabled.length,
      total: staging.length + active.length + disabled.length
    },
    tokenBudget: {
      activeEstimatedIndexTokens: active.reduce(
        (sum, entry) => sum + entry.estimatedIndexTokens,
        0
      ),
      stagingInjectedTokens: 0,
      disabledInjectedTokens: 0,
      disabledSavedTokens: disabled.reduce((sum, entry) => sum + entry.estimatedIndexTokens, 0)
    }
  })

  const client: PipelineLibraryClient = {
    list: vi.fn(async () => buildList()),
    createDraft: vi.fn(async (input) => {
      const created = makeEntry({
        slug: input.slug ?? 'new-draft',
        name: input.name,
        description: input.description ?? '',
        body: input.body,
        state: 'staging'
      })
      staging = [created, ...staging]
      return created
    }),
    updateDraft: vi.fn(async (input) => {
      const current = staging.find((item) => item.slug === input.slug)!
      const next = makeEntry({
        ...current,
        name: input.name ?? current.name,
        description: input.description ?? current.description,
        scope: input.scope ?? current.scope,
        body: input.body ?? current.body,
        slots: input.slots ?? current.slots,
        state: 'staging'
      })
      staging = staging.map((item) => (item.slug === input.slug ? next : item))
      return next
    }),
    approveDraft: vi.fn(async (input) => {
      const current = staging.find((item) => item.slug === input.slug)!
      staging = staging.filter((item) => item.slug !== input.slug)
      const targetState = input.enabled === false ? 'disabled' : 'active'
      const approved = makeEntry({
        ...current,
        name: input.name ?? current.name,
        description: input.description ?? current.description,
        scope: input.scope ?? current.scope,
        body: input.body ?? current.body,
        slots: input.slots ?? current.slots,
        state: targetState
      })
      if (targetState === 'active') {
        active = [approved, ...active]
      } else {
        disabled = [approved, ...disabled]
      }
      return approved
    }),
    discardDraft: vi.fn(async (slug) => {
      staging = staging.filter((item) => item.slug !== slug)
      return { slug, discarded: true }
    }),
    setEnabled: vi.fn(async ({ slug, enabled }) => {
      if (enabled) {
        const found = disabled.find((item) => item.slug === slug)!
        disabled = disabled.filter((item) => item.slug !== slug)
        const moved = makeEntry({ ...found, state: 'active' })
        active = [moved, ...active]
        return moved
      }
      const found = active.find((item) => item.slug === slug)!
      active = active.filter((item) => item.slug !== slug)
      const moved = makeEntry({ ...found, state: 'disabled' })
      disabled = [moved, ...disabled]
      return moved
    }),
    deletePipeline: vi.fn(async (slug) => {
      const wasActive = active.some((item) => item.slug === slug)
      active = active.filter((item) => item.slug !== slug)
      disabled = disabled.filter((item) => item.slug !== slug)
      return {
        slug,
        deleted: true,
        state: wasActive ? ('active' as const) : ('disabled' as const)
      }
    }),
    renderLaunchPrompt: vi.fn(async (input) => {
      const entry = [...active, ...disabled].find((item) => item.slug === input.slug)!
      const rendered = renderPipelineLaunchPrompt(entry, input.values)
      const updated = {
        ...entry,
        usageCount: entry.usageCount + 1,
        lastStatus: 'succeeded' as const
      }
      return {
        slug: updated.slug,
        name: updated.name,
        prompt: rendered.prompt,
        resolvedValues: rendered.resolvedValues,
        usedDefaults: rendered.usedDefaults,
        entry: updated
      }
    })
  }

  return client
}

describe('PipelineLibraryDrawer', () => {
  it('supports path sanitization, selection-to-slot conversion, SOP card view, and anti-misclick discard & save-without-enabling', async () => {
    const draft = makeEntry({
      slug: 'release-checklist',
      name: 'Release Checklist',
      state: 'staging',
      body: '## Prepare\nInspect /Users/example-user/workspace/demo for service-api.',
      source: { kind: 'task', title: 'v2.0 release' }
    })
    const client = createFakeClient({ staging: [draft] })

    render(<PipelineLibraryDrawer open onOpenChange={vi.fn()} client={client} />)

    await waitFor(() => {
      expect(screen.getByText('Pending Review (1)')).toBeTruthy()
    })

    // Token budget shows 0 active tokens and 0 tokens for drafts/disabled
    expect(screen.getByText(/Active: 0/)).toBeTruthy()
    expect(screen.getByText(/Drafts \(1\) & disabled \(0\): 0 tokens/)).toBeTruthy()

    // One-click local path sanitization replaces synthetic path with [target_path]
    expect(screen.getByText(/Detected 1 hardcoded local path/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Replace with \[target_path\]/i }))

    const editor = screen.getByLabelText('Pipeline Markdown body')
    if (!(editor instanceof HTMLTextAreaElement)) {
      throw new Error('Expected Markdown editor textarea')
    }
    expect(editor.value).toContain('[target_path]')
    expect(editor.value).not.toContain('/Users/example-user/workspace/demo')

    // Select text in Markdown editor and convert into parameter slot
    const start = editor.value.indexOf('service-api')
    const end = start + 'service-api'.length
    editor.setSelectionRange(start, end)
    fireEvent.click(screen.getByRole('button', { name: /Convert selection to \[slot\]/i }))
    expect(editor.value).toContain('[service_api]')

    // Switch to SOP cards view and verify parsed step card renders
    fireEvent.click(screen.getByRole('button', { name: /SOP cards/i }))
    expect(screen.getByText('Prepare')).toBeTruthy()

    // Anti-misclick Discard requires confirmation before invoking discardDraft
    fireEvent.click(screen.getByRole('button', { name: /^Discard$/i }))
    expect(client.discardDraft).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Confirm discard/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }))

    // Save without enabling approves directly into disabled (enabled: false)
    fireEvent.click(screen.getByRole('button', { name: /Save without enabling/i }))
    await waitFor(() => {
      expect(client.approveDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'release-checklist',
          enabled: false
        })
      )
    })
  })

  it('toggles library switch, auto-focuses first launch input, and supports Fill into chat vs Dispatch now', async () => {
    const activeEntry = makeEntry({
      slug: 'incident-triage',
      name: 'Incident Triage',
      state: 'active',
      body: '## Triage\nInspect [service_name] in [region].',
      slots: [
        { name: 'service_name', required: true },
        { name: 'region', required: false, defaultValue: 'us-east' }
      ],
      usageCount: 2,
      lastStatus: 'succeeded'
    })
    const client = createFakeClient({ active: [activeEntry] })
    const onFillComposer = vi.fn()
    const onLaunch = vi.fn()
    const onOpenChange = vi.fn()

    render(
      <PipelineLibraryDrawer
        open
        onOpenChange={onOpenChange}
        initialTab="library"
        onFillComposer={onFillComposer}
        onLaunch={onLaunch}
        client={client}
      />
    )

    await waitFor(() => {
      expect(screen.getByText('Incident Triage')).toBeTruthy()
    })

    // Toggle active pipeline off via Switch
    const toggle = screen.getByRole('switch', { name: /Toggle Incident Triage/i })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(client.setEnabled).toHaveBeenCalledWith({ slug: 'incident-triage', enabled: false })
    })

    // Open Launch dialog and verify first parameter input receives auto-focus
    fireEvent.click(screen.getByRole('button', { name: /Launch/i }))
    const firstInput = await screen.findByLabelText('[service_name]')
    if (!(firstInput instanceof HTMLInputElement)) {
      throw new Error('Expected service_name input')
    }
    await waitFor(() => {
      expect(document.activeElement).toBe(firstInput)
    })

    // Attempting fill without required value shows validation error
    fireEvent.click(screen.getByRole('button', { name: /Fill into chat input/i }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(onFillComposer).not.toHaveBeenCalled()

    // Fill required parameter and click "Fill into chat input" -> insert mode only
    fireEvent.change(firstInput, { target: { value: 'checkout' } })
    fireEvent.click(screen.getByRole('button', { name: /Fill into chat input/i }))

    await waitFor(() => {
      expect(onFillComposer).toHaveBeenCalledTimes(1)
      expect(onLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'insert',
          prompt: expect.stringContaining('Inspect checkout in us-east.')
        })
      )
    })

    // Re-open Launch dialog and click "Dispatch now" -> dispatch mode (does not call onFillComposer)
    fireEvent.click(screen.getByRole('button', { name: /Launch/i }))
    const nextFirstInput = await screen.findByLabelText('[service_name]')
    if (!(nextFirstInput instanceof HTMLInputElement)) {
      throw new Error('Expected service_name input')
    }
    fireEvent.change(nextFirstInput, { target: { value: 'payments' } })
    fireEvent.click(screen.getByRole('button', { name: /Dispatch now/i }))

    await waitFor(() => {
      expect(onLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'dispatch',
          prompt: expect.stringContaining('Inspect payments in us-east.')
        })
      )
    })
    expect(onFillComposer).toHaveBeenCalledTimes(1)
  })

  it('filters entries with search, switches tabs, and approves directly into active library', async () => {
    const draft = makeEntry({
      slug: 'nightly-audit',
      name: 'Nightly Audit',
      state: 'staging',
      body: '## Audit\nCheck [service].'
    })
    const activeA = makeEntry({
      slug: 'deploy-web',
      name: 'Deploy Web',
      state: 'active',
      body: 'Deploy [env].'
    })
    const activeB = makeEntry({
      slug: 'backup-db',
      name: 'Backup DB',
      state: 'active',
      body: 'Backup [cluster].'
    })
    const client = createFakeClient({ staging: [draft], active: [activeA, activeB] })

    render(<PipelineLibraryDrawer open onOpenChange={vi.fn()} client={client} />)

    await waitFor(() => {
      expect(screen.getByText('Pending Review (1)')).toBeTruthy()
      expect(screen.getByText('Library (2)')).toBeTruthy()
    })

    // Approve & enable moves draft into active library and switches to Library tab
    fireEvent.click(screen.getByRole('button', { name: /Approve & enable/i }))
    await waitFor(() => {
      expect(client.approveDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'nightly-audit',
          enabled: true,
          scope: 'primary-bot'
        })
      )
    })

    await waitFor(() => {
      expect(screen.getByText('Deploy Web')).toBeTruthy()
      expect(screen.getByText('Backup DB')).toBeTruthy()
    })

    // Search filters library entries cleanly
    const searchInput = screen.getByLabelText('Search pipelines')
    fireEvent.change(searchInput, { target: { value: 'backup' } })
    expect(screen.getByText('Backup DB')).toBeTruthy()
    expect(screen.queryByText('Deploy Web')).toBeNull()
  })
})
