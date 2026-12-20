// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type {
  ProjectKanbanBot,
  ProjectKanbanCard as ProjectKanbanCardData,
  ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'
import { ProjectKanbanCard } from './ProjectKanbanCard'

vi.mock('@/components/bots/BotAvatar', () => ({
  BotAvatar: ({
    bot,
    interactive,
    showMotionBadge
  }: {
    bot: { name: string }
    interactive?: boolean
    showMotionBadge?: boolean
  }) => (
    <span
      data-testid="bot-avatar"
      data-interactive={String(interactive)}
      data-show-motion-badge={String(showMotionBadge)}
    >
      {bot.name}
    </span>
  )
}))

const BOT: ProjectKanbanBot = {
  id: 'bot-coord',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Coordinator Bot',
  avatar: null,
  avatarColor: null,
  avatarOutfit: null,
  agent: 'codex',
  projectId: 'proj-docs',
  paused: false,
  folderWorkspaceId: 'fw-coord',
  chatSessionId: 'session-coord'
}

const PROJECT: ProjectKanbanProject = {
  id: 'proj-docs',
  name: 'Docs Project',
  kind: 'folder',
  rootPath: '/projects/docs',
  badgeColor: '#10b981',
  hasProjectMd: true,
  projectMdPath: '/projects/docs/PROJECT.md',
  projectMdExcerpt: null,
  instructionsPath: null,
  activeAutomationCount: 0,
  boundBotIds: ['bot-coord']
}

function makeCard(overrides: Partial<ProjectKanbanCardData> = {}): ProjectKanbanCardData {
  const item: BotItem = {
    uid: 'item-1',
    number: 12,
    owner: { botId: BOT.id, name: BOT.name },
    title: 'Review release checklist',
    description: null,
    doneMeans: null,
    status: 'working',
    chat: { id: 'session-coord', kind: 'home', title: 'Home Chat' },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 100_000,
    createdAt: 100_000,
    updatedAt: 100_000,
    closedAt: null,
    ...overrides.item
  }
  return {
    uid: item.uid,
    number: item.number,
    title: item.title,
    summary: 'Waiting on verification',
    column: 'in_progress',
    isArchivedDone: false,
    isSnoozed: false,
    effectiveProjectId: PROJECT.id,
    explicitProjectId: null,
    ownerBotId: BOT.id,
    collaboratorBotIds: [],
    progress: { completed: 2, total: 4, source: 'lifecycle' },
    deliverables: [],
    elapsedSinceAt: 100_000,
    ...overrides,
    item
  }
}

afterEach(cleanup)

describe('ProjectKanbanCard', () => {
  it('omits footer completely when deliverables and inline options are empty, and hides project tag inside project lanes', () => {
    const { container } = render(
      <TooltipProvider>
        <ProjectKanbanCard
          card={makeCard({ deliverables: [] })}
          project={PROJECT}
          ownerBot={BOT}
          collaboratorBots={[]}
          hideProjectTag={true}
          selected={false}
          submitting={false}
          now={160_000}
          onSelect={vi.fn()}
          onOpenChat={vi.fn()}
          onSnooze={vi.fn()}
          onHide={vi.fn()}
          onInlineAnswer={vi.fn()}
        />
      </TooltipProvider>
    )

    expect(container.querySelector('[data-kanban-card-footer]')).toBeNull()
    expect(screen.queryByText('Docs Project')).toBeNull()
    const avatar = screen.getByTestId('bot-avatar')
    expect(avatar.getAttribute('data-interactive')).toBe('false')
    expect(avatar.getAttribute('data-show-motion-badge')).toBe('false')
  })

  it('renders inline Needs You option buttons and submits without selecting the card', () => {
    const onSelect = vi.fn()
    const onInlineAnswer = vi.fn()
    const card = makeCard({
      column: 'needs_you',
      deliverables: [{ kind: 'pr', count: 1, label: '1 PR' }],
      item: {
        ...makeCard().item,
        status: 'needs_you',
        question: {
          eventId: 'e5',
          text: 'Ship today?',
          gist: 'Ship today?',
          decisions: [
            {
              question: 'Ship today?',
              replies: [
                { label: 'Ship now', recommended: true },
                { label: 'Hold', recommended: false }
              ]
            }
          ]
        }
      }
    })

    render(
      <TooltipProvider>
        <ProjectKanbanCard
          card={card}
          project={PROJECT}
          ownerBot={BOT}
          collaboratorBots={[]}
          hideProjectTag={false}
          selected={false}
          submitting={false}
          now={160_000}
          onSelect={onSelect}
          onOpenChat={vi.fn()}
          onSnooze={vi.fn()}
          onHide={vi.fn()}
          onInlineAnswer={onInlineAnswer}
        />
      </TooltipProvider>
    )

    expect(screen.getByText('Docs Project')).toBeTruthy()
    expect(screen.getByText('1 PR')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Ship now' }))
    expect(onInlineAnswer).toHaveBeenCalledWith(card, 'Ship now')
    expect(onSelect).not.toHaveBeenCalled()
  })
})
