// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatPacedMarkdown } from '../../markdown/NativeChatPacedMarkdown'
import { NativeChatBotRequestCard } from '../../NativeChatBotRequestCard'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '../visuals/native-chat-visual-owner'
import {
  clearDeliverableArtifactCache,
  type DeliverableArtifactDocument
} from './native-chat-deliverable-artifact-client'
import { NativeChatDeliverableArtifactCard } from './NativeChatDeliverableArtifactCard'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  callBotRpc: vi.fn(),
  openDeliverableArtifactInRightSplit: vi.fn(),
  revealDeliverableArtifactInFolder: vi.fn(),
  canRevealDeliverableArtifactInFolder: vi.fn((..._args: unknown[]) => true),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  writeText: vi.fn(async () => {})
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => mocks.callRuntimeRpc(...args)
}))

vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: (...args: unknown[]) => mocks.callBotRpc(...args)
}))

vi.mock('./native-chat-deliverable-artifact-open', () => ({
  canRevealDeliverableArtifactInFolder: (...args: unknown[]) =>
    mocks.canRevealDeliverableArtifactInFolder(...args),
  openDeliverableArtifactInRightSplit: (...args: unknown[]) =>
    mocks.openDeliverableArtifactInRightSplit(...args),
  revealDeliverableArtifactInFolder: (...args: unknown[]) =>
    mocks.revealDeliverableArtifactInFolder(...args)
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
    info: vi.fn()
  }
}))

vi.mock('@/lib/bot-catalog', () => ({
  openBotHomeTab: vi.fn(),
  useBots: () => [
    {
      id: 'bot-analyst',
      name: 'Analyst Bot',
      hostId: 'local',
      folderWorkspaceId: 'folder-analyst',
      chatSessionId: 'session-analyst',
      paused: false
    }
  ],
  useBotsEnabled: () => false
}))

vi.mock('@/components/sidebar/workspace-card/activity/use-worktree-activity-status', () => ({
  useWorktreeActivityStatus: () => 'idle'
}))

const LOCAL_OWNER: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'session-main-1',
  worktreeId: 'folder:workspace-1',
  tabId: 'tab-chat-1'
}

const SAMPLE_DOC: DeliverableArtifactDocument = {
  file: 'deliverables/report.md',
  name: 'report.md',
  resolvedPath: '/tmp/chat-scratch/0123456789abcdef0123456789abcdef/deliverables/report.md',
  sizeBytes: 12_288,
  extension: '.md',
  mimeKind: 'markdown',
  previewable: true,
  truncated: false
}

beforeEach(() => {
  clearDeliverableArtifactCache()
  vi.clearAllMocks()
  mocks.callRuntimeRpc.mockReset()
  mocks.canRevealDeliverableArtifactInFolder.mockReturnValue(true)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mocks.writeText },
    configurable: true
  })
})

afterEach(() => {
  cleanup()
})

describe('NativeChatDeliverableArtifactCard', () => {
  it('opens in right split on body click, reveals in folder without bubbling, and expands inline preview with copy/open actions', async () => {
    mocks.callRuntimeRpc.mockImplementation(
      async (_target: unknown, _method: string, params: { includePreview?: boolean }) => ({
        ok: true,
        exists: true,
        ...SAMPLE_DOC,
        ...(params.includePreview
          ? { previewText: '# Report Title\n\nPreview body text.', truncated: true }
          : {})
      })
    )

    render(
      <TooltipProvider>
        <NativeChatDeliverableArtifactCard
          owner={LOCAL_OWNER}
          file="deliverables/report.md"
          title="Feasibility Report"
          summary="Coupling and cost overview"
          source="Analyst Bot"
        />
      </TooltipProvider>
    )

    const cardButton = await screen.findByRole('button', {
      name: /Open Feasibility Report in right split pane/i
    })
    expect(screen.getByText('From Analyst Bot')).toBeTruthy()
    expect(screen.getByText('Coupling and cost overview')).toBeTruthy()

    // Reveal button must NOT bubble to card body open (click or keyboard Enter/Space).
    const revealBtn = screen.getByRole('button', { name: /Show in folder/i })
    fireEvent.click(revealBtn)
    fireEvent.keyDown(revealBtn, { key: 'Enter' })
    fireEvent.keyDown(revealBtn, { key: ' ' })
    expect(mocks.revealDeliverableArtifactInFolder).toHaveBeenCalledWith(
      LOCAL_OWNER,
      SAMPLE_DOC.resolvedPath
    )
    expect(mocks.openDeliverableArtifactInRightSplit).not.toHaveBeenCalled()

    // Keyboard activation on preview toggle button must NOT open right split.
    const previewBtn = screen.getByRole('button', { name: /Quick preview/i })
    fireEvent.keyDown(previewBtn, { key: 'Enter' })
    fireEvent.keyDown(previewBtn, { key: ' ' })
    expect(mocks.openDeliverableArtifactInRightSplit).not.toHaveBeenCalled()

    // Clicking card body opens in right split pane.
    fireEvent.click(cardButton)
    expect(mocks.openDeliverableArtifactInRightSplit).toHaveBeenCalledTimes(1)

    // Expanding quick preview loads truncated markdown preview, truncation notice, and "Copy preview" action.
    fireEvent.click(previewBtn)
    await waitFor(() => {
      expect(screen.getByText(/Preview body text\./i)).toBeTruthy()
    })
    expect(screen.getByText(/Preview truncated at 512 KB/i)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Copy preview/i }))
    await waitFor(() => {
      expect(mocks.writeText).toHaveBeenCalledWith('# Report Title\n\nPreview body text.')
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Preview excerpt copied to clipboard')

    fireEvent.click(screen.getByRole('button', { name: /Open in right split/i }))
    expect(mocks.openDeliverableArtifactInRightSplit).toHaveBeenCalledTimes(2)

    // Collapsing quick preview hides the inline preview drawer.
    fireEvent.click(screen.getByRole('button', { name: /Collapse preview/i }))
    expect(screen.queryByText(/Preview body text\./i)).toBeNull()
  })

  it('shows "Copy full text" and full-text copy toast when preview is not truncated', async () => {
    mocks.callRuntimeRpc.mockImplementation(
      async (_target: unknown, _method: string, params: { includePreview?: boolean }) => ({
        ok: true,
        exists: true,
        ...SAMPLE_DOC,
        ...(params.includePreview
          ? { previewText: '# Short Report\n\nComplete body.', truncated: false }
          : {})
      })
    )

    render(
      <TooltipProvider>
        <NativeChatDeliverableArtifactCard
          owner={LOCAL_OWNER}
          file="deliverables/report.md"
          title="Short Report"
        />
      </TooltipProvider>
    )

    const previewBtn = await screen.findByRole('button', { name: /Quick preview/i })
    fireEvent.click(previewBtn)
    await waitFor(() => {
      expect(screen.getByText(/Complete body\./i)).toBeTruthy()
    })
    expect(screen.queryByText(/Preview truncated/i)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Copy full text/i }))
    await waitFor(() => {
      expect(mocks.writeText).toHaveBeenCalledWith('# Short Report\n\nComplete body.')
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Copied text to clipboard')
  })

  it('disables the reveal button when local folder reveal is unsupported (remote or Web)', async () => {
    mocks.canRevealDeliverableArtifactInFolder.mockReturnValue(false)
    mocks.callRuntimeRpc.mockResolvedValue({
      ok: true,
      exists: true,
      ...SAMPLE_DOC
    })

    render(
      <TooltipProvider>
        <NativeChatDeliverableArtifactCard
          owner={LOCAL_OWNER}
          file="deliverables/report.md"
          title="Remote Report"
        />
      </TooltipProvider>
    )

    const revealButton = await screen.findByRole('button', {
      name: /Show in folder is only available on local desktop/i
    })
    expect(revealButton).toBeInstanceOf(HTMLButtonElement)
    expect(revealButton.hasAttribute('disabled')).toBe(true)
  })

  it('renders graceful degraded state when artifact file is missing or unreadable', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ok: false, error: 'not_found' })

    render(
      <TooltipProvider>
        <NativeChatDeliverableArtifactCard
          owner={LOCAL_OWNER}
          file="deliverables/missing.md"
          title="Missing Report"
        />
      </TooltipProvider>
    )

    expect(await screen.findByText('Artifact file unavailable')).toBeTruthy()
    expect(screen.getByText('Missing Report')).toBeTruthy()
    expect(mocks.openDeliverableArtifactInRightSplit).not.toHaveBeenCalled()
  })

  it('recovers automatically when a transient read failure succeeds on retry (streaming or restart recovery)', async () => {
    vi.useFakeTimers()
    try {
      mocks.callRuntimeRpc
        .mockRejectedValueOnce(new Error('transient_unavailable'))
        .mockResolvedValueOnce({
          ok: true,
          exists: true,
          ...SAMPLE_DOC
        })

      render(
        <TooltipProvider>
          <NativeChatDeliverableArtifactCard
            owner={LOCAL_OWNER}
            file="deliverables/report.md"
            title="Recovered Spec"
          />
        </TooltipProvider>
      )

      await vi.waitFor(() => {
        expect(screen.getByText('Artifact file unavailable')).toBeTruthy()
      })

      await vi.advanceTimersByTimeAsync(1_600)

      await vi.waitFor(() => {
        expect(
          screen.getByRole('button', { name: /Open Recovered Spec in right split pane/i })
        ).toBeTruthy()
      })
      expect(screen.queryByText('Artifact file unavailable')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('artifact: inline document pills and XSS rejection', () => {
  it('renders both inline artifact pills (deliverables/ and bare filename) and ::orca-artifact card together and opens right split from either', async () => {
    const specDoc: DeliverableArtifactDocument = {
      file: 'deliverables/architecture-spec-v1.md',
      name: 'architecture-spec-v1.md',
      resolvedPath:
        'C:\\Users\\dev\\AppData\\Roaming\\orca\\chat-scratch\\0123456789abcdef0123456789abcdef\\deliverables\\architecture-spec-v1.md',
      sizeBytes: 5046,
      extension: '.md',
      mimeKind: 'markdown',
      previewable: true,
      truncated: false
    }
    const bareDoc: DeliverableArtifactDocument = {
      file: 'summary.md',
      name: 'summary.md',
      resolvedPath:
        'C:\\Users\\dev\\AppData\\Roaming\\orca\\chat-scratch\\0123456789abcdef0123456789abcdef\\summary.md',
      sizeBytes: 512,
      extension: '.md',
      mimeKind: 'markdown',
      previewable: true,
      truncated: false
    }
    mocks.callRuntimeRpc.mockImplementation(
      async (_target: unknown, _method: string, params: { file: string }) => ({
        ok: true,
        exists: true,
        ...(params.file === 'summary.md' ? bareDoc : specDoc)
      })
    )

    const content = [
      'See [Architecture Spec v1](artifact:deliverables/architecture-spec-v1.md) and [Summary](artifact:summary.md).',
      '',
      '::orca-artifact{file="deliverables/architecture-spec-v1.md" title="Architecture Refactor Spec v1" summary="Complete engineering specification"}'
    ].join('\n')

    const { container } = render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={LOCAL_OWNER}>
          <NativeChatMarkdown content={content} visualMessageId="msg-combo" variant="document" />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    const cardButton = await screen.findByRole('button', {
      name: /Open Architecture Refactor Spec v1 in right split pane/i
    })
    fireEvent.click(cardButton)
    expect(mocks.openDeliverableArtifactInRightSplit).toHaveBeenCalledWith(
      LOCAL_OWNER,
      expect.objectContaining({ resolvedPath: specDoc.resolvedPath })
    )

    const specPill = container.querySelector(
      '[data-orca-artifact-pill="deliverables/architecture-spec-v1.md"]'
    )
    const barePill = container.querySelector('[data-orca-artifact-pill="summary.md"]')
    expect(specPill).toBeTruthy()
    expect(barePill).toBeTruthy()
    fireEvent.click(specPill!)
    fireEvent.click(barePill!)
    await waitFor(() => {
      expect(mocks.openDeliverableArtifactInRightSplit).toHaveBeenCalledWith(
        LOCAL_OWNER,
        expect.objectContaining({ resolvedPath: bareDoc.resolvedPath })
      )
    })
  })
  it('renders valid artifact: links as clickable pills opening right split and degrades invalid targets to inert text', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({
      ok: true,
      exists: true,
      ...SAMPLE_DOC
    })

    const content = [
      'See [Feasibility Report](artifact:deliverables/report.md) for full details.',
      'Unsafe links: [Traversal](artifact:../secret.md), [Reserved](artifact:CON.md), and [Script](javascript:alert(1)).'
    ].join('\n\n')

    const { container } = render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={LOCAL_OWNER}>
          <NativeChatMarkdown content={content} visualMessageId="msg-1" variant="document" />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    const pill = container.querySelector('[data-orca-artifact-pill="deliverables/report.md"]')
    expect(pill).toBeTruthy()
    fireEvent.click(pill!)
    await waitFor(() => {
      expect(mocks.openDeliverableArtifactInRightSplit).toHaveBeenCalledWith(
        LOCAL_OWNER,
        expect.objectContaining({ resolvedPath: SAMPLE_DOC.resolvedPath })
      )
    })

    // Invalid artifact: links and javascript: XSS must NOT become clickable anchors or pills.
    expect(container.querySelectorAll('a[href^="javascript:"]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-orca-artifact-pill]')).toHaveLength(1)
    expect(screen.getByText('Traversal')).toBeTruthy()
    expect(screen.getByText('Reserved')).toBeTruthy()
    expect(screen.getByText('Script')).toBeTruthy()
  })

  it('withholds incomplete ::orca-artifact tails in NativeChatPacedMarkdown while streaming and mounts cards once settled', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({
      ok: true,
      exists: true,
      ...SAMPLE_DOC
    })

    const streamingContent =
      'Review complete. See [Spec](artifact:deliverables/report.md).\n::orca-artifact{file="deliverables/rep'
    const settledContent = [
      'Review complete. See [Spec](artifact:deliverables/report.md).',
      '',
      '::orca-artifact{file="deliverables/report.md" title="Feasibility Report" summary="Final review"}'
    ].join('\n')

    const { container, rerender } = render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={LOCAL_OWNER}>
          <NativeChatPacedMarkdown
            rowKey="row-stream-1"
            content={streamingContent}
            streaming
            visualMessageId="msg-stream-1"
            variant="document"
          />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    expect(container.textContent).not.toContain('::orca-artifact{')

    rerender(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={LOCAL_OWNER}>
          <NativeChatPacedMarkdown
            rowKey="row-stream-1"
            content={settledContent}
            streaming={false}
            visualMessageId="msg-stream-1"
            variant="document"
          />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    expect(await screen.findByText('Feasibility Report')).toBeTruthy()
    expect(
      container.querySelector('[data-orca-artifact-pill="deliverables/report.md"]')
    ).toBeTruthy()
  })
})

describe('NativeChatBotRequestCard bubbled artifact auto-display', () => {
  it('displays bubbled deliverable artifact cards even while the request card is collapsed', async () => {
    mocks.callBotRpc.mockResolvedValue({
      outcome: 'answered',
      answer: 'Done. See attached report.',
      mailIds: ['msg_reply_1'],
      chatId: 'session-analyst',
      delivered: true,
      artifacts: [
        {
          file: 'deliverables/report.md',
          name: 'report.md',
          title: 'Feasibility Report',
          summary: 'Coupling and cost overview',
          sizeBytes: 12_288,
          sourceBotName: 'Analyst Bot'
        }
      ]
    })
    mocks.callRuntimeRpc.mockResolvedValue({
      ok: true,
      exists: true,
      ...SAMPLE_DOC
    })

    const { container } = render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={LOCAL_OWNER}>
          <NativeChatBotRequestCard
            card={{
              toBotId: 'bot-analyst',
              toBotName: 'Analyst Bot',
              purpose: 'question',
              subject: 'Run feasibility study',
              messageId: 'msg_req_1'
            }}
            cardId="card-1"
            timestamp={Date.now()}
            fallback="Asked Analyst Bot"
          />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    // Request details stay collapsed, yet the bubbled artifact card renders immediately below.
    expect(screen.queryByText('Done. See attached report.')).toBeNull()
    expect(await screen.findByText('Feasibility Report')).toBeTruthy()
    expect(container.querySelector('[data-bot-request-artifacts]')).toBeTruthy()
  })
})
