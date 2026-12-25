// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import type {
  PipelineEntry,
  PipelineLibraryListResult
} from '../../../../shared/pipeline-library/pipeline-library-types'
import { estimatePipelineIndexTokens } from '../../../../shared/pipeline-library/pipeline-frontmatter'
import { extractPipelineParameterSlots } from '../../../../shared/pipeline-library/pipeline-slot-parser'
import { detectLocalAbsolutePaths } from '../../../../shared/pipeline-library/pipeline-path-sanitizer'
import { renderPipelineLaunchPrompt } from '../../../../shared/pipeline-library/pipeline-launch-prompt'
import type { PipelineLibraryClient } from '@/runtime/pipeline-library/pipeline-library-client'
import { registerNativeChatComposerDestination } from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '@/components/native-chat/composer/native-chat-composer-types'
import { deliverPipelinePromptToComposer } from './pipeline-composer-bridge'
import { PipelineLibraryDrawer } from './PipelineLibraryDrawer'
import { PipelineLibraryTrigger } from './PipelineLibraryTrigger'

const initialStoreState = useAppStore.getState()

beforeEach(() => {
  useAppStore.setState({
    ...initialStoreState,
    settings: {
      ...(initialStoreState.settings ?? getDefaultSettings('/fixture-home')),
      experimentalProjectKanban: true
    }
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialStoreState, true)
  vi.restoreAllMocks()
})

function expectInputElement(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error('Expected HTMLInputElement')
  }
  return element
}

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
    updatedAt: overrides.updatedAt ?? '2026-06-01T00:00:00.000Z',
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
        updatedAt: '2026-06-01T00:05:00.000Z',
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
      const shouldRecord = input.recordUsage !== false
      const updated = shouldRecord
        ? {
            ...entry,
            usageCount: entry.usageCount + 1,
            lastStatus: input.status ?? ('succeeded' as const)
          }
        : entry
      if (shouldRecord) {
        active = active.map((item) => (item.slug === updated.slug ? updated : item))
        disabled = disabled.map((item) => (item.slug === updated.slug ? updated : item))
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

describe('PipelineLibraryDrawer & ReviewDesk', () => {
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

    expect(screen.getByText(/Active: 0/)).toBeTruthy()
    expect(screen.getByText(/Drafts \(1\) & disabled \(0\): 0 tokens/)).toBeTruthy()

    expect(screen.getByText(/Detected 1 hardcoded local path/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Replace with \[target_path\]/i }))

    const editor = screen.getByLabelText('Pipeline Markdown body')
    if (!(editor instanceof HTMLTextAreaElement)) {
      throw new Error('Expected Markdown editor textarea')
    }
    expect(editor.value).toContain('[target_path]')
    expect(editor.value).not.toContain('/Users/example-user/workspace/demo')

    const start = editor.value.indexOf('service-api')
    const end = start + 'service-api'.length
    editor.setSelectionRange(start, end)
    fireEvent.click(screen.getByRole('button', { name: /Convert selection to \[slot\]/i }))
    expect(editor.value).toContain('[service_api]')

    fireEvent.click(screen.getByRole('button', { name: /SOP cards/i }))
    expect(screen.getByText('Prepare')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /^Discard$/i }))
    expect(client.discardDraft).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Confirm discard/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }))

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

  it('preserves unsaved draft edits across tab switches and preserves slot metadata across transient bracket deletion', async () => {
    const draft = makeEntry({
      slug: 'deploy-plan',
      name: 'Deploy Plan',
      state: 'staging',
      body: 'Deploy to [target_env] now.',
      slots: [{ name: 'target_env', required: true }]
    })
    const active = makeEntry({
      slug: 'existing-active',
      name: 'Existing Active',
      state: 'active',
      body: 'Check status.'
    })
    const client = createFakeClient({ staging: [draft], active: [active] })

    render(<PipelineLibraryDrawer open onOpenChange={vi.fn()} client={client} />)

    await waitFor(() => {
      expect(screen.getByLabelText('Pipeline name')).toBeTruthy()
    })

    // Fill slot defaultValue and description
    const defaultInput = screen.getByLabelText('Default value for target_env')
    const descInput = screen.getByLabelText('Description for target_env')
    fireEvent.change(defaultInput, { target: { value: 'staging-eu' } })
    fireEvent.change(descInput, { target: { value: 'Target deployment cluster' } })

    // Temporarily delete closing `]` in body, then re-type `]` -> metadata MUST be preserved!
    const editor = screen.getByLabelText('Pipeline Markdown body')
    fireEvent.change(editor, { target: { value: 'Deploy to [target_env now.' } })
    expect(screen.queryByLabelText('Default value for target_env')).toBeNull()

    fireEvent.change(editor, { target: { value: 'Deploy to [target_env] now.' } })
    const restoredDefault = expectInputElement(
      screen.getByLabelText('Default value for target_env')
    )
    const restoredDesc = expectInputElement(screen.getByLabelText('Description for target_env'))
    expect(restoredDefault.value).toBe('staging-eu')
    expect(restoredDesc.value).toBe('Target deployment cluster')

    // Edit draft name, switch to Library tab, then switch back to Pending Review -> unsaved edits stay intact!
    const nameInput = screen.getByLabelText('Pipeline name')
    fireEvent.change(nameInput, { target: { value: 'Unsaved Custom Title' } })

    const libraryTab = screen.getByRole('tab', { name: /Library \(1\)/i })
    fireEvent.mouseDown(libraryTab)
    fireEvent.click(libraryTab)
    await waitFor(() => {
      expect(screen.getByText('Existing Active')).toBeTruthy()
    })

    const reviewTab = screen.getByRole('tab', { name: /Pending Review \(1\)/i })
    fireEvent.mouseDown(reviewTab)
    fireEvent.click(reviewTab)
    await waitFor(() => {
      expect(expectInputElement(screen.getByLabelText('Pipeline name')).value).toBe(
        'Unsaved Custom Title'
      )
    })
    expect(expectInputElement(screen.getByLabelText('Default value for target_env')).value).toBe(
      'staging-eu'
    )
  })

  it('does not double-trigger on insert, passes recordUsage: false on insert, and only increments usage after successful dispatch', async () => {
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

    // Open Launch dialog -> Fill into chat input (insert mode)
    fireEvent.click(screen.getByRole('button', { name: /Launch/i }))
    const firstInput = await screen.findByLabelText('[service_name]')
    fireEvent.change(firstInput, { target: { value: 'checkout' } })
    fireEvent.click(screen.getByRole('button', { name: /Fill into chat input/i }))

    await waitFor(() => {
      expect(onFillComposer).toHaveBeenCalledTimes(1)
    })
    // Minor-3: MUST NOT fire onLaunch too when onFillComposer handled 'insert'
    expect(onLaunch).not.toHaveBeenCalled()
    // Major-5: 'insert' mode passes recordUsage: false and NEVER increments usageCount
    expect(client.renderLaunchPrompt).toHaveBeenCalledWith({
      slug: 'incident-triage',
      values: { service_name: 'checkout', region: 'us-east' },
      recordUsage: false
    })
    expect(client.renderLaunchPrompt).toHaveBeenCalledTimes(1)

    // Re-open Launch dialog -> Dispatch now when onLaunch FAILS -> usage MUST NOT increment
    onLaunch.mockRejectedValueOnce(new Error('Dispatch refused'))
    fireEvent.click(screen.getByRole('button', { name: /Launch/i }))
    const secondInput = await screen.findByLabelText('[service_name]')
    fireEvent.change(secondInput, { target: { value: 'billing' } })
    fireEvent.click(screen.getByRole('button', { name: /Dispatch now/i }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(client.renderLaunchPrompt).not.toHaveBeenCalledWith(
      expect.objectContaining({ recordUsage: true })
    )

    // Retry Dispatch now when onLaunch SUCCEEDS -> usage increments AFTER delivery succeeds
    onLaunch.mockResolvedValueOnce(undefined)
    fireEvent.click(screen.getByRole('button', { name: /Dispatch now/i }))

    await waitFor(() => {
      expect(client.renderLaunchPrompt).toHaveBeenCalledWith({
        slug: 'incident-triage',
        values: { service_name: 'billing', region: 'us-east' },
        recordUsage: true,
        status: 'succeeded'
      })
    })
    expect(onFillComposer).toHaveBeenCalledTimes(1)
  })

  it('keeps current tab on manual refresh when Pending Review is empty', async () => {
    const active = makeEntry({
      slug: 'ops-check',
      name: 'Ops Check',
      state: 'active',
      body: 'Run checks.'
    })
    const client = createFakeClient({ staging: [], active: [active] })

    render(<PipelineLibraryDrawer open onOpenChange={vi.fn()} client={client} />)

    // Initial open auto-switches to Library when staging is empty
    await waitFor(() => {
      expect(screen.getByText('Ops Check')).toBeTruthy()
    })

    // User switches explicitly to empty Pending Review tab
    const reviewTab = screen.getByRole('tab', { name: /Pending Review \(0\)/i })
    fireEvent.mouseDown(reviewTab)
    fireEvent.click(reviewTab)
    await waitFor(() => {
      expect(screen.getByText('No drafts awaiting review')).toBeTruthy()
    })

    // Clicking Refresh MUST keep the user on Pending Review (no forced tab switch!)
    fireEvent.click(screen.getByRole('button', { name: /Refresh pipelines/i }))
    await waitFor(() => {
      expect(client.list).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByText('No drafts awaiting review')).toBeTruthy()
  })

  it('keeps Launch dialog and drawer open with error notice when delivery returns none', async () => {
    const active = makeEntry({
      slug: 'solo-flow',
      name: 'Solo Flow',
      state: 'active',
      body: 'Run [target_service].',
      slots: [{ name: 'target_service', required: true }]
    })
    const client = createFakeClient({ active: [active] })
    const onOpenChange = vi.fn()

    // Ensure clipboard fallback also fails so delivery returns 'none'
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('Clipboard blocked'))
      }
    })

    render(
      <PipelineLibraryDrawer
        open
        onOpenChange={onOpenChange}
        initialTab="library"
        client={client}
      />
    )

    await waitFor(() => {
      expect(screen.getByText('Solo Flow')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: /Launch/i }))
    const input = await screen.findByLabelText('[target_service]')
    fireEvent.change(input, { target: { value: 'payments' } })
    fireEvent.click(screen.getByRole('button', { name: /Dispatch now/i }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('No active chat session')
    // Drawer was NOT closed and user's input value is still preserved in the open dialog!
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(expectInputElement(screen.getByLabelText('[target_service]')).value).toBe('payments')
  })

  it('renders self-contained <PipelineLibraryTrigger /> with pending badge and opens drawer on click', async () => {
    const draft = makeEntry({
      slug: 'pending-review-draft',
      name: 'Pending Review Draft',
      state: 'staging',
      body: 'Step 1'
    })
    const client = createFakeClient({ staging: [draft] })

    render(<PipelineLibraryTrigger client={client} />)

    await waitFor(() => {
      expect(screen.getByText('1')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /Pipelines/i }))
    await waitFor(() => {
      expect(screen.getByText('Pipeline Library')).toBeTruthy()
      expect(screen.getByText('Pending Review (1)')).toBeTruthy()
    })
  })

  it('creates quick draft with starter slot tokens and formats source.kind fallback labels', async () => {
    const manualDraft = makeEntry({
      slug: 'manual-source-draft',
      name: 'Manual Source Draft',
      state: 'staging',
      body: 'Check [target_repo].',
      source: { kind: 'manual' }
    })
    const unknownSourceDraft = makeEntry({
      slug: 'custom-source-draft',
      name: 'Custom Source Draft',
      state: 'staging',
      body: 'Check [target_repo].',
      source: { kind: 'webhook-trigger' }
    })
    const client = createFakeClient({ staging: [manualDraft, unknownSourceDraft] })

    render(<PipelineLibraryDrawer open onOpenChange={vi.fn()} client={client} />)

    await waitFor(() => {
      expect(screen.getByText('Source: Manual')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Custom Source Draft' }))
    await waitFor(() => {
      expect(screen.getByText('Source: webhook-trigger')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /New draft/i }))
    await waitFor(() => {
      expect(client.createDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.stringContaining('[target_repo]')
        })
      )
      expect(client.createDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.stringContaining('[target_branch]')
        })
      )
    })
  })
})

describe('deliverPipelinePromptToComposer', () => {
  it('dispatches cleanly via submitPrompt without touching appendText or submit and waits for inert workbench to clear', async () => {
    const workbench = document.createElement('div')
    workbench.setAttribute('data-terminal-workbench-container', '')
    workbench.setAttribute('inert', '')
    workbench.classList.add('hidden')
    const composerRoot = document.createElement('div')
    workbench.appendChild(composerRoot)
    document.body.appendChild(workbench)

    const appendText = vi.fn()
    const submit = vi.fn()
    const submitPrompt = vi.fn(async () => true)
    const focus = vi.fn(() => true)

    const handle: NativeChatComposerHandle = {
      insertAgentReferences: () => false,
      focus,
      insertTypedText: () => false,
      acceptsText: () => true,
      appendText,
      handlePasteEvent: () => {},
      pasteFromClipboard: () => {},
      contains: () => false,
      submit,
      submitPrompt
    }

    const unregister = registerNativeChatComposerDestination(
      composerRoot,
      { current: handle },
      true,
      'scope-dispatch'
    )

    try {
      const deliveryPromise = deliverPipelinePromptToComposer('Exact pipeline prompt', 'dispatch', {
        waitForReadyTimeoutMs: 300,
        closeOverlays: () => {
          setTimeout(() => {
            workbench.removeAttribute('inert')
            workbench.classList.remove('hidden')
          }, 20)
        }
      })

      const result = await deliveryPromise
      expect(result).toEqual({ delivered: 'composer', mode: 'dispatch' })
      expect(submitPrompt).toHaveBeenCalledWith('Exact pipeline prompt')
      expect(appendText).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
    } finally {
      unregister()
      workbench.remove()
    }
  })

  it('waits for inert workbench to clear in insert mode before calling appendText and focus', async () => {
    const workbench = document.createElement('div')
    workbench.setAttribute('data-terminal-workbench-container', '')
    workbench.setAttribute('inert', '')
    const composerRoot = document.createElement('div')
    workbench.appendChild(composerRoot)
    document.body.appendChild(workbench)

    const events: string[] = []
    const handle: NativeChatComposerHandle = {
      insertAgentReferences: () => false,
      focus: vi.fn(() => {
        events.push(`focus:${workbench.hasAttribute('inert') ? 'inert' : 'ready'}`)
        return true
      }),
      insertTypedText: () => false,
      acceptsText: () => true,
      appendText: vi.fn((text: string) => {
        events.push(`append:${text}:${workbench.hasAttribute('inert') ? 'inert' : 'ready'}`)
      }),
      handlePasteEvent: () => {},
      pasteFromClipboard: () => {},
      contains: () => false,
      submitPrompt: vi.fn(() => true)
    }

    const unregister = registerNativeChatComposerDestination(
      composerRoot,
      { current: handle },
      true,
      'scope-insert'
    )

    try {
      const result = await deliverPipelinePromptToComposer('Draft prompt', 'insert', {
        waitForReadyTimeoutMs: 300,
        closeOverlays: () => {
          setTimeout(() => {
            workbench.removeAttribute('inert')
          }, 20)
        }
      })

      expect(result.delivered).toBe('composer')
      expect(result.mode).toBe('insert')
      expect(events).toEqual(['append:Draft prompt:ready', 'focus:ready'])
      expect(handle.submitPrompt).not.toHaveBeenCalled()
    } finally {
      unregister()
      workbench.remove()
    }
  })
})
