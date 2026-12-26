import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { runCliMain } from '../cli-main'
import { formatCommandHelp, formatGroupHelp } from '../discovery/help'
import { COMMAND_SPECS } from '../specs'

function makeBot(id: string, name: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id.replace(/[^a-z0-9]/gi, '-').toLowerCase(),
    folderWorkspaceId: `ws-${id}`,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeGroup(
  id: string,
  name: string,
  botIds: string[],
  overrides: Partial<BotGroup> = {}
): BotGroup {
  return {
    id,
    name,
    hostId: 'local',
    revision: 1,
    folder: `group-${id}`,
    folderWorkspaceId: `ws-group-${id}`,
    createdAt: 100,
    members: botIds.map((botId) => ({ botId, sessionId: `bot-group-member-${id}-${botId}` })),
    replyMode: { kind: 'bot', botId: botIds[0] ?? 'bot-alpha' },
    ...overrides
  }
}

type FixtureMode = 'ok' | 'stale-revision' | 'older-owner-refusal' | 'missing-groups-rpc'

async function withBotGroupFixture(
  initialBots: Bot[],
  initialGroups: BotGroup[],
  run: (ctx: {
    bots: Bot[]
    groups: BotGroup[]
    calls: { method: string; params?: Record<string, unknown> }[]
    setMode: (mode: FixtureMode) => void
    cli: (...args: string[]) => Promise<{
      exitCode: number | undefined
      stdout: string
      stderr: string
    }>
    cliJson: (...args: string[]) => Promise<{
      exitCode: number | undefined
      envelope: Record<string, unknown>
    }>
  }) => Promise<void>
): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-group-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-group-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-group-test-runtime'
  const bots = [...initialBots]
  const groups = initialGroups.map((group) => ({ ...group, members: [...group.members] }))
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  let mode: FixtureMode = 'ok'
  let nextGroupIndex = groups.length + 1

  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string; params?: Record<string, unknown> } =
        JSON.parse(input)
      calls.push({ method: request.method, params: request.params })
      const meta = { id: request.id, _meta: { runtimeId } }

      if (request.method === 'bots.list') {
        socket.end(
          `${JSON.stringify({ ...meta, ok: true, result: { bots, threadReplies: true } })}\n`
        )
        return
      }
      if (request.method === 'bots.groups.list') {
        if (mode === 'missing-groups-rpc') {
          socket.end(
            `${JSON.stringify({
              ...meta,
              ok: false,
              error: { code: 'method_not_found', message: 'Unknown method: bots.groups.list' }
            })}\n`
          )
          return
        }
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { groups } })}\n`)
        return
      }
      if (request.method === 'bots.groups.create') {
        if (mode === 'older-owner-refusal') {
          socket.end(
            `${JSON.stringify({
              ...meta,
              ok: false,
              error: {
                code: 'internal_error',
                message:
                  'Use the group chat as its human owner. Bots use the explicit question or handoff action.'
              }
            })}\n`
          )
          return
        }
        const name = String(request.params?.name ?? '')
        const rawBotIds = request.params?.botIds
        const botIds = Array.isArray(rawBotIds)
          ? rawBotIds.filter((entry): entry is string => typeof entry === 'string')
          : []
        const created = makeGroup(`grp-${nextGroupIndex++}`, name, botIds)
        groups.push(created)
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { group: created } })}\n`)
        return
      }
      if (request.method === 'bots.groups.update') {
        if (mode === 'older-owner-refusal') {
          socket.end(
            `${JSON.stringify({
              ...meta,
              ok: false,
              error: {
                code: 'internal_error',
                message:
                  'Use the group chat as its human owner. Bots use the explicit question or handoff action.'
              }
            })}\n`
          )
          return
        }
        if (mode === 'stale-revision') {
          socket.end(
            `${JSON.stringify({
              ...meta,
              ok: false,
              error: {
                code: 'internal_error',
                message: 'The group changed. Reopen this dialog and try again.',
                data: { botFailure: { code: 'groupChanged' } }
              }
            })}\n`
          )
          return
        }
        const groupId = String(request.params?.groupId ?? '')
        const revision = Number(request.params?.revision ?? 0)
        const rawBotIds = request.params?.botIds
        const botIds = Array.isArray(rawBotIds)
          ? rawBotIds.filter((entry): entry is string => typeof entry === 'string')
          : []
        const index = groups.findIndex((entry) => entry.id === groupId)
        if (index === -1) {
          socket.end(
            `${JSON.stringify({
              ...meta,
              ok: false,
              error: { code: 'invalid_argument', message: 'Group not found' }
            })}\n`
          )
          return
        }
        const previous = groups[index]
        if (previous.revision !== revision) {
          socket.end(
            `${JSON.stringify({
              ...meta,
              ok: false,
              error: {
                code: 'internal_error',
                message: 'The group changed. Reopen this dialog and try again.',
                data: { botFailure: { code: 'groupChanged' } }
              }
            })}\n`
          )
          return
        }
        const updated: BotGroup = {
          ...previous,
          revision: previous.revision + 1,
          members: botIds.map(
            (botId) =>
              previous.members.find((member) => member.botId === botId) ?? {
                botId,
                sessionId: `bot-group-member-${previous.id}-${botId}`
              }
          )
        }
        groups[index] = updated
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { group: updated } })}\n`)
        return
      }
      socket.end(
        `${JSON.stringify({
          ...meta,
          ok: false,
          error: { code: 'method_not_found', message: `Unknown method: ${request.method}` }
        })}\n`
      )
    })
  })

  const originalExitCode = process.exitCode
  const logs: string[] = []
  const errs: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
    logs.push(args.map(String).join(' '))
  })
  const errSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
    errs.push(args.map(String).join(' '))
  })
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1,
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )

    const cli = async (...args: string[]) => {
      logs.length = 0
      errs.length = 0
      process.exitCode = undefined
      await runCliMain(['bot', 'group', ...args, '--environment', 'local'], profile)
      return {
        exitCode: process.exitCode,
        stdout: logs.join('\n'),
        stderr: errs.join('\n')
      }
    }

    const cliJson = async (...args: string[]) => {
      const result = await cli(...args, '--json')
      const envelope: Record<string, unknown> = JSON.parse(result.stdout)
      return {
        exitCode: result.exitCode,
        envelope
      }
    }

    await run({
      bots,
      groups,
      calls,
      setMode: (next) => {
        mode = next
      },
      cli,
      cliJson
    })
  } finally {
    process.exitCode = originalExitCode
    logSpy.mockRestore()
    errSpy.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
}

describe('orca bot group CLI', () => {
  it('supports help output, positional <group>, --group alias, and GLOBAL_FLAGS validation', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const groupHelp = formatGroupHelp(COMMAND_SPECS, ['bot', 'group'])
    expect(groupHelp).toContain('list')
    expect(groupHelp).toContain('show')
    expect(groupHelp).toContain('create')
    expect(groupHelp).toContain('add')
    expect(groupHelp).toContain('remove')

    const showSpec = COMMAND_SPECS.find((spec) => spec.path.join(' ') === 'bot group show')!
    expect(formatCommandHelp(showSpec)).toContain('--group <group>')
    expect(formatCommandHelp(showSpec)).toContain('--environment')
    expect(formatCommandHelp(showSpec)).toContain('--pairing-code')

    // Positional and --group alias parse cleanly; passing both conflicts.
    const pos = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(
        [
          'bot',
          'group',
          'add',
          'alpha-group',
          '--member',
          'alpha-bot',
          '--pairing-code',
          'orca://pair?t=1'
        ],
        paths,
        COMMAND_SPECS
      )
    )
    expect(() => validateCommandAndFlags(COMMAND_SPECS, pos)).not.toThrow()
    expect(pos.flags.get('group')).toBe('alpha-group')
    expect(pos.flags.get('pairing-code')).toBe('orca://pair?t=1')

    const conflict = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(
        ['bot', 'group', 'show', 'pos-group', '--group', 'flag-group'],
        paths,
        COMMAND_SPECS
      )
    )
    expect(() => validateCommandAndFlags(COMMAND_SPECS, conflict)).toThrow(
      'Pass --group either positionally or as a flag, not both.'
    )
  })

  it('handles empty list and full create/list/show/add/remove lifecycle including Chinese UTF-8 names', async () => {
    const bots = [
      makeBot('bot-cn-1', '测试机器人甲', { agent: 'codex' }),
      makeBot('bot-cn-2', '测试机器人乙', { agent: 'claude', paused: true }),
      makeBot('bot-cn-3', '测试机器人丙', { agent: 'pi' }),
      makeBot('bot-alpha', 'alpha-bot', { agent: 'codex' })
    ]

    await withBotGroupFixture(bots, [], async ({ cli, cliJson, calls }) => {
      // Empty list exits 0 in both human and JSON modes.
      const emptyText = await cli('list')
      expect(emptyText.exitCode).toBeUndefined()
      expect(emptyText.stdout).toBe('No bot groups found.')

      const emptyJson = await cliJson('list')
      expect(emptyJson.exitCode).toBeUndefined()
      expect(emptyJson.envelope).toMatchObject({
        ok: true,
        result: { groups: [] },
        _meta: { runtimeId: 'bot-group-test-runtime' }
      })

      // Create with Chinese group name, Chinese member names, and repeated --member deduplication.
      const created = await cliJson(
        'create',
        '--name',
        '研发测试群',
        '--member',
        '测试机器人甲',
        '--member',
        'bot-cn-1',
        '--member',
        '测试机器人乙'
      )
      expect(created.exitCode).toBeUndefined()
      expect(created.envelope).toMatchObject({
        ok: true,
        result: {
          group: {
            id: 'grp-1',
            name: '研发测试群',
            revision: 1,
            memberCount: 2,
            members: [
              {
                id: 'bot-cn-1',
                name: '测试机器人甲',
                agent: 'codex',
                paused: false,
                remote: false
              },
              { id: 'bot-cn-2', name: '测试机器人乙', agent: 'claude', paused: true, remote: false }
            ]
          }
        },
        _meta: { runtimeId: 'bot-group-test-runtime' }
      })

      // List shows the created group with member count and summary.
      const listed = await cli('list')
      expect(listed.exitCode).toBeUndefined()
      expect(listed.stdout).toBe('研发测试群 (2 members: 测试机器人甲, 测试机器人乙)  id: grp-1')

      // Show works with positional Chinese name and with --group ID alias.
      const shownByName = await cli('show', '研发测试群')
      expect(shownByName.exitCode).toBeUndefined()
      expect(shownByName.stdout).toContain('Group: 研发测试群')
      expect(shownByName.stdout).toContain('ID: grp-1')
      expect(shownByName.stdout).toContain('测试机器人甲 (codex)  id: bot-cn-1')
      expect(shownByName.stdout).toContain('测试机器人乙 (claude, paused)  id: bot-cn-2')

      const shownByFlag = await cliJson('show', '--group', 'grp-1')
      expect(shownByFlag.envelope).toMatchObject({
        ok: true,
        result: { group: { id: 'grp-1', name: '研发测试群', memberCount: 2 } }
      })

      // Add mixes a new member (repeated twice) and an already-member.
      const added = await cliJson(
        'add',
        '研发测试群',
        '--member',
        '测试机器人丙',
        '--member',
        '测试机器人丙',
        '--member',
        '测试机器人甲'
      )
      expect(added.exitCode).toBeUndefined()
      expect(added.envelope).toMatchObject({
        ok: true,
        result: {
          changed: true,
          added: [{ id: 'bot-cn-3', name: '测试机器人丙' }],
          alreadyMembers: [{ id: 'bot-cn-1', name: '测试机器人甲' }],
          group: { id: 'grp-1', revision: 2, memberCount: 3 }
        }
      })

      // Idempotent add when all targets are already members makes no update RPC.
      const updatesBeforeIdempotent = calls.filter((c) => c.method === 'bots.groups.update').length
      const idempotentText = await cli('add', '--group', 'grp-1', '--member', '测试机器人丙')
      expect(idempotentText.exitCode).toBeUndefined()
      expect(idempotentText.stdout).toBe(
        'No changes to bot group "研发测试群" (id: grp-1); already members: 测试机器人丙.'
      )
      const idempotentJson = await cliJson('add', '研发测试群', '--member', '测试机器人丙')
      expect(idempotentJson.envelope).toMatchObject({
        ok: true,
        result: {
          changed: false,
          added: [],
          alreadyMembers: [{ id: 'bot-cn-3', name: '测试机器人丙' }]
        }
      })
      expect(calls.filter((c) => c.method === 'bots.groups.update').length).toBe(
        updatesBeforeIdempotent
      )

      // Remove deduplicates repeated targets and keeps remaining members.
      const removed = await cliJson(
        'remove',
        '研发测试群',
        '--member',
        '测试机器人乙',
        '--member',
        'bot-cn-2'
      )
      expect(removed.exitCode).toBeUndefined()
      expect(removed.envelope).toMatchObject({
        ok: true,
        result: {
          changed: true,
          removed: [{ id: 'bot-cn-2', name: '测试机器人乙' }],
          group: { id: 'grp-1', revision: 3, memberCount: 2 }
        }
      })

      const removedText = await cli('remove', '--group', 'grp-1', '--member', '测试机器人丙')
      expect(removedText.exitCode).toBeUndefined()
      expect(removedText.stdout).toBe(
        'Removed 测试机器人丙 from bot group "研发测试群" (id: grp-1, 1 member remaining).'
      )
    })
  })

  it('validates create, add, and remove error paths atomically without mutating', async () => {
    const bots = [
      makeBot('bot-alpha', 'alpha-bot'),
      makeBot('bot-beta', 'beta-bot'),
      makeBot('bot-gamma', 'gamma-bot'),
      makeBot('bot-dup-1', 'shared-bot'),
      makeBot('bot-dup-2', 'shared-bot')
    ]
    const groups = [
      makeGroup('grp-main', 'Core Squad', ['bot-alpha', 'bot-beta']),
      makeGroup('grp-dup-1', 'Duplicate Group', ['bot-alpha', 'bot-gamma']),
      makeGroup('grp-dup-2', 'Duplicate Group', ['bot-beta', 'bot-gamma'])
    ]

    await withBotGroupFixture(bots, groups, async ({ cliJson, calls }) => {
      const writeCount = () =>
        calls.filter((c) => c.method === 'bots.groups.create' || c.method === 'bots.groups.update')
          .length

      // Name validation errors on create.
      for (const badName of ['', '   ', 'Line\nBreak', 'x'.repeat(65)]) {
        const res = await cliJson(
          'create',
          '--name',
          badName,
          '--member',
          'alpha-bot',
          '--member',
          'beta-bot'
        )
        expect(res.exitCode).toBe(1)
        expect(res.envelope).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
      }

      // Duplicate group name (case-insensitive).
      const dupName = await cliJson(
        'create',
        '--name',
        'core squad',
        '--member',
        'alpha-bot',
        '--member',
        'beta-bot'
      )
      expect(dupName.exitCode).toBe(1)
      expect(dupName.envelope).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('already exists') }
      })

      // Fewer than 2 distinct members (including duplicate single bot).
      const tooFew = await cliJson(
        'create',
        '--name',
        'Solo Team',
        '--member',
        'alpha-bot',
        '--member',
        'bot-alpha'
      )
      expect(tooFew.exitCode).toBe(1)
      expect(tooFew.envelope).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('at least 2') }
      })

      // Non-existent member fails atomically.
      const missingMember = await cliJson(
        'create',
        '--name',
        'New Squad',
        '--member',
        'alpha-bot',
        '--member',
        'ghost-bot'
      )
      expect(missingMember.exitCode).toBe(1)
      expect(missingMember.envelope).toMatchObject({
        ok: false,
        error: { code: 'selector_not_found', message: expect.stringContaining('ghost-bot') }
      })

      // Ambiguous member name lists all matching candidate IDs.
      const ambiguousBot = await cliJson(
        'create',
        '--name',
        'Ambiguous Squad',
        '--member',
        'alpha-bot',
        '--member',
        'shared-bot'
      )
      expect(ambiguousBot.exitCode).toBe(1)
      expect(ambiguousBot.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'selector_ambiguous',
          message: expect.stringMatching(/bot-dup-1.*bot-dup-2/)
        }
      })

      // Ambiguous group name lists all matching candidate IDs.
      const ambiguousGroup = await cliJson('show', 'Duplicate Group')
      expect(ambiguousGroup.exitCode).toBe(1)
      expect(ambiguousGroup.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'selector_ambiguous',
          message: expect.stringMatching(/grp-dup-1.*grp-dup-2/)
        }
      })

      // Self-reference and group-reference rejected on add.
      const selfAdd = await cliJson('add', 'Core Squad', '--member', 'grp-main')
      expect(selfAdd.exitCode).toBe(1)
      expect(selfAdd.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('as a member of itself')
        }
      })

      const otherGroupAdd = await cliJson('add', 'Core Squad', '--member', 'grp-dup-1')
      expect(otherGroupAdd.exitCode).toBe(1)
      expect(otherGroupAdd.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('Cannot use bot group')
        }
      })

      // Remove rejects non-members clearly.
      const removeNonMember = await cliJson('remove', 'Core Squad', '--member', 'gamma-bot')
      expect(removeNonMember.exitCode).toBe(1)
      expect(removeNonMember.envelope).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('not a member') }
      })

      // Remove rejects leaving 0 local members.
      const removeAll = await cliJson(
        'remove',
        'Core Squad',
        '--member',
        'alpha-bot',
        '--member',
        'beta-bot'
      )
      expect(removeAll.exitCode).toBe(1)
      expect(removeAll.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('keep at least 1 local member bot')
        }
      })

      // Atomic guarantee: none of the invalid calls issued any write RPC.
      expect(writeCount()).toBe(0)
    })
  })

  it('translates concurrent modification conflicts and older-host incompatibilities cleanly', async () => {
    const bots = [
      makeBot('bot-alpha', 'alpha-bot'),
      makeBot('bot-beta', 'beta-bot'),
      makeBot('bot-gamma', 'gamma-bot')
    ]
    const groups = [makeGroup('grp-1', 'Alpha Team', ['bot-alpha', 'bot-beta'])]

    await withBotGroupFixture(bots, groups, async ({ cliJson, setMode }) => {
      // Stale revision / concurrent modification returns conflict with retry guidance.
      setMode('stale-revision')
      const conflict = await cliJson('add', 'Alpha Team', '--member', 'gamma-bot')
      expect(conflict.exitCode).toBe(1)
      expect(conflict.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'conflict',
          message: expect.stringContaining('changed concurrently')
        }
      })

      // Older host rejecting local CLI group mutations returns incompatible_runtime.
      setMode('older-owner-refusal')
      const olderCreate = await cliJson(
        'create',
        '--name',
        'Beta Team',
        '--member',
        'alpha-bot',
        '--member',
        'beta-bot'
      )
      expect(olderCreate.exitCode).toBe(1)
      expect(olderCreate.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'incompatible_runtime',
          message: expect.stringContaining('Update Orca')
        }
      })

      // Older host missing bots.groups.list returns incompatible_runtime.
      setMode('missing-groups-rpc')
      const missingRpc = await cliJson('list')
      expect(missingRpc.exitCode).toBe(1)
      expect(missingRpc.envelope).toMatchObject({
        ok: false,
        error: {
          code: 'incompatible_runtime',
          message: expect.stringContaining('Update Orca')
        }
      })
    })
  })
})
