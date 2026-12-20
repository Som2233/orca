import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import type { BotItem, BotItemLinkView } from '../bots/bot-items'
import {
  buildKanbanSwimlanes,
  classifyKanbanColumn,
  deriveKanbanCardDeliverables,
  PROJECT_KANBAN_RECENT_DONE_WINDOW_MS,
  resolveEffectiveProjectId
} from './project-kanban-projection'
import {
  PROJECT_KANBAN_INDEPENDENT_LANE_ID,
  type ProjectKanbanBot,
  type ProjectKanbanCard,
  type ProjectKanbanProject
} from './project-kanban-types'

const NOW = 1_700_000_000_000

function makeCard(
  overrides: Partial<ProjectKanbanCard> & Pick<ProjectKanbanCard, 'uid' | 'number' | 'title'>
): ProjectKanbanCard {
  const baseItem: BotItem = {
    uid: overrides.uid,
    number: overrides.number,
    owner: { botId: overrides.ownerBotId ?? 'bot-1', name: 'Coordinator Bot' },
    title: overrides.title,
    description: null,
    doneMeans: null,
    status: overrides.column === 'needs_you' ? 'needs_you' : 'working',
    chat: { id: 'chat-1', kind: 'home', title: 'Home Chat' },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: NOW - 10_000,
    createdAt: NOW - 20_000,
    updatedAt: NOW - 10_000,
    closedAt: null
  }
  return {
    uid: overrides.uid,
    number: overrides.number,
    title: overrides.title,
    summary: overrides.summary ?? null,
    column: overrides.column ?? 'in_progress',
    isArchivedDone: overrides.isArchivedDone ?? false,
    isSnoozed: overrides.isSnoozed ?? false,
    effectiveProjectId: overrides.effectiveProjectId ?? null,
    explicitProjectId: overrides.explicitProjectId ?? null,
    ownerBotId: overrides.ownerBotId ?? 'bot-1',
    collaboratorBotIds: overrides.collaboratorBotIds ?? [],
    progress: overrides.progress ?? { completed: 2, total: 4, source: 'lifecycle' },
    deliverables: overrides.deliverables ?? [],
    elapsedSinceAt: overrides.elapsedSinceAt ?? NOW - 10_000,
    item: overrides.item ?? baseItem
  }
}

describe('project-kanban projection', () => {
  it('filters Recent Done strictly to 24h by default and reveals older items when includeArchivedDone is true', () => {
    const recentDone = {
      status: 'done' as const,
      snoozedUntil: null,
      closedAt: NOW - (PROJECT_KANBAN_RECENT_DONE_WINDOW_MS - 60_000),
      updatedAt: NOW,
      lastActivityAt: NOW
    }
    const archivedDone = {
      status: 'done' as const,
      snoozedUntil: null,
      closedAt: NOW - (PROJECT_KANBAN_RECENT_DONE_WINDOW_MS + 60_000),
      updatedAt: NOW,
      lastActivityAt: NOW
    }

    expect(classifyKanbanColumn(recentDone, NOW, false)).toEqual({
      column: 'recent_done',
      isArchivedDone: false,
      isSnoozed: false
    })
    expect(classifyKanbanColumn(archivedDone, NOW, false)).toBeNull()
    expect(classifyKanbanColumn(archivedDone, NOW, true)).toEqual({
      column: 'recent_done',
      isArchivedDone: true,
      isSnoozed: false
    })

    // Snoozed Needs You moves into Queued until wake time.
    expect(
      classifyKanbanColumn(
        {
          status: 'needs_you',
          snoozedUntil: NOW + 3_600_000,
          closedAt: null,
          updatedAt: NOW,
          lastActivityAt: NOW
        },
        NOW,
        false
      )
    ).toEqual({
      column: 'queued',
      isArchivedDone: false,
      isSnoozed: true
    })
  })

  it('derives strictly non-zero deliverable badges with deduplicated PRs and dispatch chains', () => {
    expect(deriveKanbanCardDeliverables([])).toEqual([])

    const links: BotItemLinkView[] = [
      {
        kind: 'dispatch',
        ref: 'ctx-1',
        latest: 'ctx-2',
        title: 'Step 1',
        state: 'completed',
        host: null,
        startedAt: 1,
        settledAt: 2,
        report: null,
        pr: {
          shown: true,
          ref: 'org/repo#42',
          number: 42,
          url: 'https://github.com/org/repo/pull/42',
          state: 'open',
          checks: null,
          review: null,
          checkedAt: null
        }
      },
      {
        kind: 'dispatch',
        ref: 'ctx-2',
        latest: null,
        title: 'Step 2',
        state: 'working',
        host: null,
        startedAt: 2,
        settledAt: null,
        report: null,
        pr: null
      },
      {
        kind: 'pr',
        ref: 'org/repo#42',
        pr: null
      },
      {
        kind: 'file',
        ref: 'docs/report.md'
      }
    ]

    const deliverables = deriveKanbanCardDeliverables(links)
    expect(deliverables).toEqual([
      {
        kind: 'pr',
        count: 1,
        label: '1 PR',
        url: 'https://github.com/org/repo/pull/42'
      },
      {
        kind: 'workers',
        count: 1,
        label: '1 Worker'
      },
      {
        kind: 'files',
        count: 1,
        label: '1 File'
      }
    ])
  })

  it('applies fallback attribution priority: item -> bot -> dispatch -> null', () => {
    const known = new Set(['proj-a', 'proj-b', 'proj-c'])
    expect(
      resolveEffectiveProjectId({
        itemProjectId: 'proj-a',
        botProjectId: 'proj-b',
        linkedDispatchProjectId: 'proj-c',
        knownProjectIds: known
      })
    ).toBe('proj-a')
    expect(
      resolveEffectiveProjectId({
        itemProjectId: null,
        botProjectId: 'proj-b',
        linkedDispatchProjectId: 'proj-c',
        knownProjectIds: known
      })
    ).toBe('proj-b')
    expect(
      resolveEffectiveProjectId({
        itemProjectId: null,
        botProjectId: null,
        linkedDispatchProjectId: 'proj-c',
        knownProjectIds: known
      })
    ).toBe('proj-c')
    expect(
      resolveEffectiveProjectId({
        itemProjectId: null,
        botProjectId: null,
        linkedDispatchProjectId: null,
        knownProjectIds: known
      })
    ).toBeNull()

    // Empty knownProjectIds Set (e.g. all projects deleted) clears stale project IDs.
    expect(
      resolveEffectiveProjectId({
        itemProjectId: 'proj-deleted',
        botProjectId: 'proj-also-deleted',
        linkedDispatchProjectId: 'proj-gone',
        knownProjectIds: new Set()
      })
    ).toBeNull()

    // Omitting knownProjectIds skips membership filtering.
    expect(
      resolveEffectiveProjectId({
        itemProjectId: 'proj-any',
        botProjectId: null,
        linkedDispatchProjectId: null
      })
    ).toBe('proj-any')
  })

  it('auto-hides idle bots in By Bot mode when scaling to 18 bots and keeps Independent pool in By Project mode', () => {
    const projects: ProjectKanbanProject[] = [
      {
        id: 'proj-docs',
        name: 'Docs Project',
        kind: 'folder',
        rootPath: '/projects/docs',
        badgeColor: '#10b981',
        hasProjectMd: true,
        projectMdPath: '/projects/docs/PROJECT.md',
        projectMdExcerpt: 'Docs guidelines',
        instructionsPath: null,
        activeAutomationCount: 1,
        boundBotIds: ['bot-1']
      }
    ]
    const bots: ProjectKanbanBot[] = Array.from({ length: 18 }, (_, index) => ({
      id: `bot-${index + 1}`,
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: `Worker Bot ${index + 1}`,
      avatar: null,
      avatarColor: null,
      avatarOutfit: null,
      agent: 'codex',
      projectId: index === 0 ? 'proj-docs' : null,
      paused: false,
      folderWorkspaceId: `fw-${index + 1}`,
      chatSessionId: `session-${index + 1}`
    }))

    const cards: ProjectKanbanCard[] = [
      makeCard({
        uid: 'c-1',
        number: 1,
        title: 'Publish handbook',
        column: 'needs_you',
        effectiveProjectId: 'proj-docs',
        ownerBotId: 'bot-1'
      }),
      makeCard({
        uid: 'c-2',
        number: 2,
        title: 'Quick ad-hoc research',
        column: 'in_progress',
        effectiveProjectId: null,
        ownerBotId: 'bot-2'
      })
    ]

    const byProject = buildKanbanSwimlanes({ projects, bots, cards }, { groupBy: 'project' })
    expect(byProject.lanes.map((lane) => lane.id)).toEqual([
      'proj-docs',
      PROJECT_KANBAN_INDEPENDENT_LANE_ID
    ])
    expect(byProject.lanes[0]!.columns.needs_you).toHaveLength(1)
    expect(byProject.lanes[1]!.columns.in_progress).toHaveLength(1)

    const byBot = buildKanbanSwimlanes({ projects, bots, cards }, { groupBy: 'bot' })
    expect(byBot.lanes.map((lane) => lane.id)).toEqual(['bot:bot-1', 'bot:bot-2'])
    expect(byBot.idleBots).toHaveLength(16)
    expect(byBot.idleBots.map((bot) => bot.id)).not.toContain('bot-1')
    expect(byBot.idleBots.map((bot) => bot.id)).not.toContain('bot-2')
  })
})
