import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { StandingProgramManifest } from '#shared/programs/standing-program-types'
import { StandingProgramStore } from '../../../../bots/standing-program-store'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { isStandingProgramInObservePhase } from '../../dispatch/mandate-rpc-policy'
import { HARNESS_RPC_METHODS } from './harness-rpc-methods'
import { matchProgramDeliverables } from './longterm-programs-queries'
import {
  readLongTermProgramsList,
  transitionLongTermProgramPhaseRpc
} from './longterm-programs-rpc'

function makeManifest(overrides: Partial<StandingProgramManifest> = {}): StandingProgramManifest {
  return {
    schemaVersion: 1,
    programId: 'prog-steward-demo',
    title: 'Weekly Account Stewardship',
    scopeTag: 'ops-watch',
    scopeKey: 'scope-steward-demo',
    mountsRef: {
      readOnlyPaths: ['/refs/guide'],
      writablePaths: ['/work/reports'],
      worktreeRepos: [],
      exclusiveResources: ['account:demo-01']
    },
    parentItemNumber: 8,
    phase: 'observe',
    defaultMandateTier: 'M2_REVERSIBLE_ROUTINE',
    observeStartedAt: new Date(1_700_000_000_000 - 2 * 86_400_000).toISOString(),
    observeMinDays: 7,
    ownerPrincipal: 'orca:owner',
    allowedPrincipals: ['orca:owner'],
    notes: 'Monitor weekly account metrics and report anomalies.',
    ...overrides
  }
}

describe('Module 3 long-term programs RPC (harness.programs.list & transitionPhase)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('projects manifests, SCOPE.md redlines, subtasks, channels, and CAS deliverables', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-m3-prog-'))
    dirs.push(root)
    const userDataPath = join(root, 'userData')
    const homeDir = join(root, 'home')
    const memoryRoot = join(root, 'memory')
    const safeOut = join(root, 'reports')
    await Promise.all([
      mkdir(join(memoryRoot, 'scopes', 'scope-steward-demo'), { recursive: true }),
      mkdir(userDataPath, { recursive: true }),
      mkdir(homeDir, { recursive: true }),
      mkdir(safeOut, { recursive: true })
    ])
    await writeFile(
      join(memoryRoot, 'scopes', 'scope-steward-demo', 'SCOPE.md'),
      '# Scope Rules\n- Never send external replies without local confirmation.\n- Keep weekly logs inside reports directory.\n',
      'utf8'
    )
    const deliverableBody = '# Weekly Summary\nAll metrics steady.\n'
    const sha = createHash('sha256').update(deliverableBody).digest('hex')
    await mkdir(join(userDataPath, 'deliverables-cas', sha), { recursive: true })
    await writeFile(
      join(userDataPath, 'deliverables-cas', sha, 'scope-steward-demo-report.md'),
      deliverableBody,
      'utf8'
    )

    const nowMs = 1_700_000_000_000
    const db = new OrchestrationDb(':memory:')
    try {
      const manifest = makeManifest({
        mountsRef: {
          readOnlyPaths: [],
          writablePaths: [safeOut],
          worktreeRepos: [],
          exclusiveResources: ['account:demo-01']
        }
      })
      const store = new StandingProgramStore(db, { userDataPath, homeDir, now: () => nowMs })
      const proposed = await store.proposeStandingProgram({
        manifest,
        allowOwnerDirect: true
      })
      db.db
        .prepare(
          `UPDATE security_approval_requests SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ? WHERE approval_id = ?`
        )
        .run(nowMs, proposed.approvalId)
      await store.activateApprovedProgram({ approvalId: proposed.approvalId })

      db.db
        .prepare(
          `INSERT INTO scope_anchor_bindings (
             anchor_type, anchor_key, program_id, scope_key, owner_principal,
             allowed_principals_json, bound_mandate_tier, target_bot, target_chat_id,
             last_dispatch_id, status, updated_at
           ) VALUES ('slack_thread', 'slack:T1:C9', 'prog-steward-demo', 'scope-steward-demo', 'orca:owner', '["orca:owner"]', 'M2_REVERSIBLE_ROUTINE', 'bot-ops', 'chat-ops', 'disp-1', 'active', ?)`
        )
        .run(new Date(nowMs).toISOString())
      db.db
        .prepare(
          `INSERT INTO tasks (id, run_id, task_title, spec, status, deps, verification_status, created_at)
           VALUES ('task-m3-1', 'run-1', 'Audit weekly metrics', '- Program-Id: \`prog-steward-demo\`', 'completed', '[]', 'step1_passed', ?)`
        )
        .run(new Date(nowMs).toISOString())

      const result = await readLongTermProgramsList(
        db,
        { includeArchived: true },
        { userDataPath, homeDir, memoryRoot, now: () => nowMs }
      )

      expect(result.programs).toHaveLength(1)
      const prog = result.programs[0]!
      expect(prog.programId).toBe('prog-steward-demo')
      expect(prog.writeLocked).toBe(true)
      expect(prog.observeDayNumber).toBe(3)
      expect(prog.scopeRules.exists).toBe(true)
      expect(prog.scopeRules.lines).toEqual([
        'Never send external replies without local confirmation.',
        'Keep weekly logs inside reports directory.'
      ])
      expect(prog.subtasks).toEqual([
        expect.objectContaining({
          id: 'task-m3-1',
          title: 'Audit weekly metrics',
          status: 'auto_checked'
        })
      ])
      expect(prog.externalChannels).toEqual([
        expect.objectContaining({
          anchorType: 'slack_thread',
          anchorKey: 'slack:T1:C9',
          requiresOutboundConfirm: true
        })
      ])
      expect(prog.participantBotIds).toContain('bot-ops')
      expect(prog.deliverables).toHaveLength(1)
      expect(prog.deliverables[0]?.fileName).toBe('scope-steward-demo-report.md')
    } finally {
      db.close()
    }
  })

  it('enforces local-only caller guard and toggles observe <-> active write-lock live', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-m3-phase-'))
    dirs.push(root)
    const userDataPath = join(root, 'userData')
    const homeDir = join(root, 'home')
    const safeOut = join(root, 'reports')
    await Promise.all([
      mkdir(userDataPath, { recursive: true }),
      mkdir(homeDir, { recursive: true }),
      mkdir(safeOut, { recursive: true })
    ])

    const nowMs = 1_700_000_000_000
    const db = new OrchestrationDb(':memory:')
    try {
      const store = new StandingProgramStore(db, { userDataPath, homeDir, now: () => nowMs })
      const proposed = await store.proposeStandingProgram({
        manifest: makeManifest({
          mountsRef: {
            readOnlyPaths: [],
            writablePaths: [safeOut],
            worktreeRepos: [],
            exclusiveResources: []
          }
        }),
        allowOwnerDirect: true
      })
      db.db
        .prepare(
          `UPDATE security_approval_requests SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ? WHERE approval_id = ?`
        )
        .run(nowMs, proposed.approvalId)
      await store.activateApprovedProgram({ approvalId: proposed.approvalId })

      expect(isStandingProgramInObservePhase(db, { programId: 'prog-steward-demo' })).toBe(true)

      // Non-local caller (CLI / bot) MUST be rejected
      await expect(
        transitionLongTermProgramPhaseRpc(
          db,
          { programId: 'prog-steward-demo', nextPhase: 'active' },
          { caller: { kind: 'local-cli' } },
          { userDataPath, homeDir, now: () => nowMs }
        )
      ).rejects.toThrow(/forbidden/i)

      // Desktop owner transitions observe -> active (releases observe write-lock)
      const active = await transitionLongTermProgramPhaseRpc(
        db,
        { programId: 'prog-steward-demo', nextPhase: 'active' },
        { caller: { kind: 'desktop' } },
        { userDataPath, homeDir, now: () => nowMs }
      )
      expect(active.phase).toBe('active')
      expect(active.writeLocked).toBe(false)
      expect(isStandingProgramInObservePhase(db, { programId: 'prog-steward-demo' })).toBe(false)

      // Desktop owner switches back active -> observe after 10 days: resets observeStartedAt to Day 1/7 (M-01)
      const tenDaysLaterMs = nowMs + 10 * 86_400_000
      const backToObserve = await transitionLongTermProgramPhaseRpc(
        db,
        { programId: 'prog-steward-demo', nextPhase: 'observe' },
        { caller: { kind: 'desktop' } },
        { userDataPath, homeDir, now: () => tenDaysLaterMs }
      )
      expect(backToObserve.phase).toBe('observe')
      expect(backToObserve.writeLocked).toBe(true)
      expect(backToObserve.observeStartedAt).toBe(new Date(tenDaysLaterMs).toISOString())
      expect(backToObserve.observeDayNumber).toBe(1)
      expect(isStandingProgramInObservePhase(db, { programId: 'prog-steward-demo' })).toBe(true)
    } finally {
      db.close()
    }
  })

  it('M-04: enforces local-owner auth on harness.deliverables.list/read and prevents short scopeTag false positives', async () => {
    const listMethod = HARNESS_RPC_METHODS.find((m) => m.name === 'harness.deliverables.list')
    const readMethod = HARNESS_RPC_METHODS.find((m) => m.name === 'harness.deliverables.read')
    expect(listMethod).toBeDefined()
    expect(readMethod).toBeDefined()

    await expect(
      listMethod!.handler({} as never, { caller: { kind: 'local-cli' } } as never)
    ).rejects.toThrow(/forbidden/i)
    await expect(
      readMethod!.handler(
        { sha256: 'a'.repeat(64), fileName: 'report.md' } as never,
        { caller: { kind: 'local-cli' } } as never
      )
    ).rejects.toThrow(/forbidden/i)

    const shortTagManifest = makeManifest({
      programId: 'prog-short-ops',
      scopeKey: 'scope-short-ops',
      scopeTag: 'ops'
    })
    const uiTagManifest = makeManifest({
      programId: 'prog-ui-polish',
      scopeKey: 'scope-ui-polish',
      scopeTag: 'ui'
    })
    const fakeItems = [
      {
        sha256: '1'.repeat(64),
        fileName: 'devops-notes.md',
        title: 'DevOps Architecture Notes',
        summary: 'General platform guide',
        sizeBytes: 120,
        extension: '.md' as const,
        mimeKind: 'markdown' as const,
        previewable: true,
        updatedAt: 1000,
        resolvedPath: '/cas/devops-notes.md',
        duplicateNames: [],
        collapsedDrafts: []
      },
      {
        sha256: '2'.repeat(64),
        fileName: 'guide.md',
        title: 'User Guide',
        summary: 'Onboarding manual',
        sizeBytes: 120,
        extension: '.md' as const,
        mimeKind: 'markdown' as const,
        previewable: true,
        updatedAt: 1000,
        resolvedPath: '/cas/guide.md',
        duplicateNames: [],
        collapsedDrafts: []
      },
      {
        sha256: '3'.repeat(64),
        fileName: 'ops-unrelated.md',
        title: 'Random Ops Draft',
        summary: 'Unrelated draft',
        sizeBytes: 120,
        extension: '.md' as const,
        mimeKind: 'markdown' as const,
        previewable: true,
        updatedAt: 1000,
        resolvedPath: '/cas/ops-unrelated.md',
        duplicateNames: [],
        collapsedDrafts: []
      },
      {
        sha256: '4'.repeat(64),
        fileName: 'scope-short-ops-weekly.md',
        title: 'Weekly Report',
        summary: 'Tagged [ops] cleanly',
        sizeBytes: 120,
        extension: '.md' as const,
        mimeKind: 'markdown' as const,
        previewable: true,
        updatedAt: 1000,
        resolvedPath: '/cas/scope-short-ops-weekly.md',
        duplicateNames: [],
        collapsedDrafts: []
      }
    ]

    expect(matchProgramDeliverables(fakeItems, shortTagManifest).map((i) => i.fileName)).toEqual([
      'scope-short-ops-weekly.md'
    ])
    expect(matchProgramDeliverables(fakeItems, uiTagManifest)).toEqual([])
  })
})
