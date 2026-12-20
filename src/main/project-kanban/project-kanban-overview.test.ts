import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BOT_ITEMS_MIGRATIONS } from '../bots/bot-items-schema'
import { BotItemsStore } from '../bots/bot-items-store'
import type { BotItemBotActor } from '../bots/bot-items-input'
import type { Bot } from '../../shared/bot-types'
import type { BotItem } from '../../shared/bots/bot-items'
import type { Project } from '../../shared/project/project-types'
import { buildProjectKanbanOverview } from './project-kanban-overview'

const BOT_ACTOR: BotItemBotActor = { kind: 'bot', botId: 'bot-coord', chatId: 'chat-home' }

function makeBot(id: string, name: string, projectId?: string): Bot {
  return {
    id,
    hostId: 'local',
    name,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    chatSessionId: `session-${id}`,
    ...(projectId ? { projectId } : {}),
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeItem(
  overrides: Partial<BotItem> & Pick<BotItem, 'uid' | 'number' | 'title'>
): BotItem {
  return {
    uid: overrides.uid,
    number: overrides.number,
    owner: overrides.owner ?? { botId: 'bot-coord', name: 'Coordinator Bot' },
    projectId: overrides.projectId ?? null,
    title: overrides.title,
    description: overrides.description ?? null,
    doneMeans: overrides.doneMeans ?? null,
    status: overrides.status ?? 'working',
    chat: overrides.chat ?? { id: 'chat-home', kind: 'home', title: 'Home Chat' },
    madeBy: overrides.madeBy ?? null,
    question: overrides.question ?? null,
    closeNote: overrides.closeNote ?? null,
    wait: overrides.wait ?? null,
    links: overrides.links ?? [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: overrides.snoozedUntil ?? null,
    lastActivityAt: overrides.lastActivityAt ?? 1_000,
    createdAt: overrides.createdAt ?? 1_000,
    updatedAt: overrides.updatedAt ?? 1_000,
    closedAt: overrides.closedAt ?? null
  }
}

describe('project_id additive column and Kanban overview project attribution', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('adds items.project_id without raising write floor and round-trips add/set/clear', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'orca-kanban-db-'))
    dirs.push(dir)
    const dbPath = path.join(dir, 'bot-items.sqlite')

    const store = BotItemsStore.open(dbPath)
    expect(store.readOnly).toBe(false)

    const added = store.add(
      {
        ownerBotId: 'bot-coord',
        chatId: 'chat-home',
        source: { kind: 'home', title: 'Home Chat' },
        projectId: 'proj-docs',
        title: 'Write architecture notes',
        status: 'working',
        links: []
      },
      BOT_ACTOR,
      5_000
    )

    expect(store.get(added.uid)?.projectId).toBe('proj-docs')

    store.set(added.uid, { projectId: 'proj-web' }, BOT_ACTOR, 6_000)
    expect(store.get(added.uid)?.projectId).toBe('proj-web')

    // Empty string clears project_id back to null.
    store.set(added.uid, { projectId: '' }, BOT_ACTOR, 7_000)
    expect(store.get(added.uid)?.projectId).toBeNull()

    const listed = store.listForKanban({
      botIds: ['bot-coord'],
      recentDoneSince: 0,
      includeArchivedDone: false
    })
    expect(listed.items.map((entry) => entry.uid)).toEqual([added.uid])
    store.dispose()

    const rawDb = new SyncDatabase(dbPath)
    try {
      const floor = rawDb
        .prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'")
        .get()?.value
      const version = rawDb.pragma('user_version', { simple: true })
      const hasCol = rawDb
        .prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'project_id'")
        .get()
      expect(floor).toBe(5)
      expect(version).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(hasCol).toBeTruthy()
    } finally {
      rawDb.close()
    }
  })

  it('resolves project attribution via item -> bot -> dispatch worktree -> independent fallback', async () => {
    const projects: Project[] = [
      {
        id: 'proj-alpha',
        displayName: 'Alpha App',
        badgeColor: '#3b82f6',
        kind: 'git',
        sourceRepoIds: ['repo-alpha'],
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'proj-docs',
        displayName: 'Docs Project',
        badgeColor: '#10b981',
        kind: 'folder',
        sourceRepoIds: ['repo-docs'],
        createdAt: 1,
        updatedAt: 1
      }
    ]
    const bots: Bot[] = [
      makeBot('bot-bound', 'Coordinator Bot', 'proj-docs'),
      makeBot('bot-free', 'Design Bot')
    ]

    const items: BotItem[] = [
      makeItem({
        uid: 'item-explicit',
        number: 1,
        title: 'Explicit overrides bound bot',
        owner: { botId: 'bot-bound', name: 'Coordinator Bot' },
        projectId: 'proj-alpha'
      }),
      makeItem({
        uid: 'item-bot-fallback',
        number: 2,
        title: 'Inherits owning bot project',
        owner: { botId: 'bot-bound', name: 'Coordinator Bot' },
        projectId: null
      }),
      makeItem({
        uid: 'item-dispatch-fallback',
        number: 3,
        title: 'Inherits linked dispatch worktree repo project',
        owner: { botId: 'bot-free', name: 'Design Bot' },
        projectId: null,
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx-alpha-1',
            latest: null,
            title: 'Implement feature',
            state: 'working',
            host: null,
            startedAt: 100,
            settledAt: null,
            report: null,
            pr: null
          }
        ]
      }),
      makeItem({
        uid: 'item-independent',
        number: 4,
        title: 'Independent quick task',
        owner: { botId: 'bot-free', name: 'Design Bot' },
        projectId: null
      })
    ]

    const fakeOrchDb = {
      getWorkerDispatch: (id: string) =>
        id === 'ctx-alpha-1' ? { worktree_id: 'repo-alpha::/worktrees/feat' } : undefined,
      getDispatchContextById: () => undefined
    }

    const overview = await buildProjectKanbanOverview(
      {
        listProjects: () => projects,
        listVisibleRepos: () => [],
        listVisibleProjectHostSetups: () => [],
        listAutomations: () => [],
        listBots: () => bots,
        botsEnabled: () => true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for OrchestrationDb lookup methods.
        getOrchestrationDbIfAvailable: () => fakeOrchDb as never,
        readKanbanItems: async () => ({ items, archivedDoneCount: 0 })
      },
      { now: 10_000 }
    )

    const byUid = new Map(overview.cards.map((card) => [card.uid, card]))
    expect(byUid.get('item-explicit')?.effectiveProjectId).toBe('proj-alpha')
    expect(byUid.get('item-bot-fallback')?.effectiveProjectId).toBe('proj-docs')
    expect(byUid.get('item-dispatch-fallback')?.effectiveProjectId).toBe('proj-alpha')
    expect(byUid.get('item-independent')?.effectiveProjectId).toBeNull()
  })
})
