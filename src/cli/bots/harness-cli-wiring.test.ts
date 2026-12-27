import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import type { StandingProgramManifest } from '#shared/programs/standing-program-types'
import { parseArgs } from '../arguments/args'
import { ORCHESTRATION_INBOX_HANDLERS } from '../orchestration/messages/message-inbox-handlers'
import { PROGRAM_HANDLERS } from '../projects/program-propose-cli'
import { BOT_CAPABILITIES_COMMAND_SPECS } from '../specs/bot-capabilities'
import { ORCHESTRATION_COMMAND_SPECS } from '../specs/orchestration'
import { PROJECT_COMMAND_SPECS } from '../specs/project'
import { BOT_CAPABILITIES_HANDLERS } from './bot-capabilities-cli'

describe('Harness P1 CLI specs & handlers (SRC-10, SRC-13)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('wires bot capabilities show/propose, program propose, and orchestration handback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-cli-harness-'))
    dirs.push(dir)
    const outDir = join(dir, 'out')
    await mkdir(outDir, { recursive: true })
    const bundlePath = join(dir, 'bundle.json')
    const manifestPath = join(dir, 'manifest.json')
    const bundle: BotCapabilityBundle = {
      schemaVersion: 3,
      botId: 'bot-ops',
      routingCard: { summary: 'Ops', accepts: ['audit'], excludes: [], slaTier: 'light' },
      toolkit: {
        cliMode: 'none',
        authorizedCliCommands: [],
        relayMcpServers: [],
        vaultSkillIds: []
      },
      mountsAndLocks: {
        readOnlyPaths: [],
        writablePaths: [outDir],
        worktreeRepos: [],
        exclusiveResources: [],
        secretGrants: []
      },
      policyAndProbes: {
        maxMandateTier: 'M1_READ_AND_REPORT',
        m1AllowedRpcMethods: [],
        m2AllowedRpcMethods: [],
        m3RequiresTwoPhaseGrant: true,
        verificationProbes: ['no_secret_leak']
      }
    }
    const manifest: StandingProgramManifest = {
      schemaVersion: 1,
      programId: 'prog-1',
      title: 'Audit Program',
      scopeTag: 'audit',
      scopeKey: 'acct-1',
      mountsRef: {
        readOnlyPaths: [],
        writablePaths: [outDir],
        worktreeRepos: [],
        exclusiveResources: []
      },
      parentItemNumber: 1,
      phase: 'setup',
      defaultMandateTier: 'M1_READ_AND_REPORT',
      observeMinDays: 7,
      ownerPrincipal: 'orca:owner',
      allowedPrincipals: ['orca:owner']
    }
    await writeFile(bundlePath, JSON.stringify(bundle), 'utf8')
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8')

    const calls: { method: string; params: unknown }[] = []
    const client = {
      isRemote: false,
      call: async (method: string, params: unknown) => {
        calls.push({ method, params })
        if (method === 'bots.list') {
          return { ok: true, result: { bots: [{ id: 'bot-ops', name: 'OpsBot', folder: 'ops' }] } }
        }
        if (method === 'bots.capabilities.propose') {
          return {
            ok: true,
            result: {
              botId: 'bot-ops',
              approvalId: 'apr_1',
              payloadDigest: 'abc',
              approvalStatus: 'pending_owner_approval',
              expiresAt: 9999
            }
          }
        }
        if (method === 'program.propose') {
          return {
            ok: true,
            result: {
              programId: 'prog-1',
              approvalId: 'apr_2',
              payloadDigest: 'def',
              status: 'pending_owner_approval',
              expiresAt: 9999
            }
          }
        }
        if (method === 'orchestration.handback') {
          return {
            ok: true,
            result: {
              askId: 'ask_1',
              reason: 'auth_challenge',
              reassignmentCount: 1,
              escalated: false,
              leasePaused: true,
              leaseEpoch: 2,
              surfaceLockKey: 'resource:acct-1'
            }
          }
        }
        return { ok: true, result: { botId: 'bot-ops', record: null } }
      }
    }
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const parseWithSpec = (argv: string[], specs: typeof BOT_CAPABILITIES_COMMAND_SPECS) => {
      const parsed = parseArgs(argv, undefined, specs)
      const spec = specs.find(
        (candidate) =>
          candidate.path.length <= parsed.commandPath.length &&
          candidate.path.every((segment, index) => segment === parsed.commandPath[index])
      )
      if (spec?.positionalArgs) {
        const rest = parsed.commandPath.slice(spec.path.length)
        spec.positionalArgs.forEach((argName, index) => {
          if (rest[index] !== undefined && !parsed.flags.has(argName)) {
            parsed.flags.set(argName, rest[index])
          }
        })
      }
      return parsed
    }

    const showParsed = parseWithSpec(
      ['bot', 'capabilities', 'show', 'OpsBot', '--json'],
      BOT_CAPABILITIES_COMMAND_SPECS
    )
    await BOT_CAPABILITIES_HANDLERS['bot capabilities show']({
      client: client as never,
      flags: showParsed.flags,
      cwd: dir,
      json: true
    })

    const capParsed = parseWithSpec(
      ['bot', 'capabilities', 'propose', 'OpsBot', '--bundle-file', bundlePath, '--json'],
      BOT_CAPABILITIES_COMMAND_SPECS
    )
    await BOT_CAPABILITIES_HANDLERS['bot capabilities propose']({
      client: client as never,
      flags: capParsed.flags,
      cwd: dir,
      json: true
    })

    const progParsed = parseWithSpec(
      ['program', 'propose', '--manifest-file', manifestPath, '--json'],
      PROJECT_COMMAND_SPECS
    )
    await PROGRAM_HANDLERS['program propose']({
      client: client as never,
      flags: progParsed.flags,
      cwd: dir,
      json: true
    })

    const hbParsed = parseWithSpec(
      [
        'orchestration',
        'handback',
        '--id',
        'ask_1',
        '--reason',
        'auth_challenge',
        '--note',
        '2FA',
        '--json'
      ],
      ORCHESTRATION_COMMAND_SPECS
    )
    await ORCHESTRATION_INBOX_HANDLERS['orchestration handback']({
      client: client as never,
      flags: hbParsed.flags,
      cwd: dir,
      json: true
    })

    expect(calls.map((c) => c.method)).toEqual([
      'bots.list',
      'bots.capabilities.show',
      'bots.list',
      'bots.capabilities.propose',
      'program.propose',
      'orchestration.handback'
    ])
  })
})
