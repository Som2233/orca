import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GlobalComposingStateSchema,
  OutboxSendIntentSchema
} from '#shared/attention/outbox-gate-types'
import { BotSchema } from '#shared/bot-types'
import {
  M3ActionPlanSchema,
  type StandingProgramManifest
} from '#shared/programs/standing-program-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { StandingProgramStore, controlPlaneProgramMirrorPath } from './standing-program-store'

function sampleManifest(writablePath: string): StandingProgramManifest {
  return {
    schemaVersion: 1,
    programId: 'prog-cloud-ops',
    title: 'Cloud Accounts Stewardship',
    scopeTag: 'account-ops',
    scopeKey: 'acct-cloud-01',
    mountsRef: {
      readOnlyPaths: [],
      writablePaths: [writablePath],
      worktreeRepos: [],
      exclusiveResources: ['resource:acct-cloud-01']
    },
    parentItemNumber: 12,
    phase: 'setup',
    defaultMandateTier: 'M1_READ_AND_REPORT',
    observeMinDays: 7,
    slaOverrideMs: 600_000,
    ownerPrincipal: 'orca:owner',
    allowedPrincipals: ['orca:owner', 'slack:T01:U01']
  }
}

describe('StandingProgramStore & shared program/outbox/bot contracts (SRC-02, SRC-04, SRC-06)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('parses BotSchema with optional harnessRole backward-compatibly and validates Outbox & M3 schemas', () => {
    const legacyBot = {
      id: 'bot-1',
      name: 'Router',
      hostId: 'local',
      folder: 'router',
      folderWorkspaceId: 'ws-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    }
    expect(BotSchema.parse(legacyBot).harnessRole).toBeUndefined()
    expect(BotSchema.parse({ ...legacyBot, harnessRole: 'primary-router' }).harnessRole).toBe(
      'primary-router'
    )
    expect(
      BotSchema.parse({ ...legacyBot, harnessRole: 'unknown-role' }).harnessRole
    ).toBeUndefined()

    expect(
      OutboxSendIntentSchema.parse({
        intentId: 'int_1',
        proposerSessionId: 'sess_1',
        targetChannelAnchor: 'slack:T01:C01',
        severity: 'L1',
        renderedBody: 'Weekly summary ready.',
        taintedExternal: false,
        m3GrantToken: null,
        gateStatus: 'queued',
        createdAt: 1000
      }).severity
    ).toBe('L1')

    expect(
      GlobalComposingStateSchema.parse({
        active: true,
        surfaces: ['chat_input', 'terminal_pty'],
        lastKeystrokeAt: 1200,
        updatedAt: 1200
      }).active
    ).toBe(true)

    expect(
      M3ActionPlanSchema.parse({
        planId: 'plan_1',
        dispatchId: 'ctx_1',
        askId: 'ask_1',
        targetBot: 'bot-ops',
        grantMode: 'single_api',
        actionSummary: 'Rotate API token',
        impactScope: 'Staging key only',
        maxWriteOps: 1,
        finalCommitGate: 'checkout_handoff_to_human',
        parameters: { keyId: 'k-1' }
      }).grantMode
    ).toBe('single_api')
  })

  it('rejects non-primary proposals, activates approved manifests in SQLite, transitions phases, and overwrites tampered disk mirror', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-program-store-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const safeOut = join(root, 'reports')
    await Promise.all([
      mkdir(homeDir, { recursive: true }),
      mkdir(userDataPath, { recursive: true }),
      mkdir(safeOut, { recursive: true })
    ])

    const db = new OrchestrationDb(':memory:')
    try {
      const store = new StandingProgramStore(db, {
        userDataPath,
        homeDir,
        now: () => 50_000
      })
      const manifest = sampleManifest(safeOut)

      // Non-primary bot caller is rejected
      await expect(
        store.proposeStandingProgram({
          manifest,
          callerBot: { id: 'worker-b' },
          primaryBotId: 'primary-a'
        })
      ).rejects.toThrow(/primary bot/i)

      // Primary bot caller succeeds and creates pending security_approval_requests row
      const proposed = await store.proposeStandingProgram({
        manifest,
        callerBot: { id: 'primary-a' },
        primaryBotId: 'primary-a',
        originSessionId: 'sess_primary',
        originMessageId: 'msg_1'
      })
      expect(proposed.status).toBe('pending_owner_approval')
      expect(store.getProgram('prog-cloud-ops')).toBeNull()

      // Approve via host_own_phone and activate
      db.db
        .prepare(
          `UPDATE security_approval_requests
           SET status = 'approved', decided_by_caller_kind = 'host_own_phone', decided_at = 51000
           WHERE approval_id = ?`
        )
        .run(proposed.approvalId)

      const activated = await store.activateApprovedProgram({ approvalId: proposed.approvalId })
      expect(activated.manifest.phase).toBe('setup')
      expect(activated.manifest.slaOverrideMs).toBe(600_000)

      // Tamper with read-only disk mirror; SQLite stays authoritative and overwrites mirror on transition
      const mirrorPath = controlPlaneProgramMirrorPath('prog-cloud-ops', userDataPath)
      await writeFile(mirrorPath, JSON.stringify({ ...manifest, phase: 'active' }), 'utf8')
      expect(store.getProgram('prog-cloud-ops')?.manifest.phase).toBe('setup')

      const observing = await store.transitionPhase('prog-cloud-ops', 'observe')
      expect(observing.manifest.phase).toBe('observe')
      expect(observing.manifest.observeStartedAt).toBeTruthy()
      const refreshedMirror = JSON.parse(await readFile(mirrorPath, 'utf8'))
      expect(refreshedMirror.phase).toBe('observe')

      const active = await store.transitionPhase('prog-cloud-ops', 'active')
      expect(active.manifest.phase).toBe('active')
      const archived = await store.transitionPhase('prog-cloud-ops', 'archived')
      expect(archived.manifest.phase).toBe('archived')

      // Invalid transition from archived throws
      await expect(store.transitionPhase('prog-cloud-ops', 'active')).rejects.toThrow(
        /cannot transition/i
      )
    } finally {
      db.close()
    }
  })

  it('M-01: resets observeStartedAt when returning active -> observe and serializes concurrent mirror exports', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-program-m01-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const safeOut = join(root, 'reports')
    await Promise.all([
      mkdir(homeDir, { recursive: true }),
      mkdir(userDataPath, { recursive: true }),
      mkdir(safeOut, { recursive: true })
    ])

    let clockMs = 1_700_000_000_000
    const db = new OrchestrationDb(':memory:')
    try {
      const store = new StandingProgramStore(db, {
        userDataPath,
        homeDir,
        now: () => clockMs
      })
      const proposed = await store.proposeStandingProgram({
        manifest: sampleManifest(safeOut),
        allowOwnerDirect: true
      })
      db.db
        .prepare(
          `UPDATE security_approval_requests
           SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
           WHERE approval_id = ?`
        )
        .run(clockMs, proposed.approvalId)
      await store.activateApprovedProgram({ approvalId: proposed.approvalId })

      const firstObserve = await store.transitionPhase('prog-cloud-ops', 'observe')
      expect(firstObserve.manifest.observeStartedAt).toBe(new Date(clockMs).toISOString())

      // Advance 10 days, promote to active, then switch back to observe -> observeStartedAt must reset
      clockMs += 10 * 86_400_000
      await store.transitionPhase('prog-cloud-ops', 'active')
      clockMs += 60_000
      const resetTs = new Date(clockMs).toISOString()
      const secondObserve = await store.transitionPhase('prog-cloud-ops', 'observe')
      expect(secondObserve.manifest.observeStartedAt).toBe(resetTs)

      // Concurrent phase transitions must converge disk mirror to latest SQLite state
      clockMs += 1_000
      const [p1, p2] = await Promise.all([
        store.transitionPhase('prog-cloud-ops', 'active'),
        store.transitionPhase('prog-cloud-ops', 'observe')
      ])
      expect(p1.manifest.phase).toBe('active')
      expect(p2.manifest.phase).toBe('observe')
      const mirrorPath = controlPlaneProgramMirrorPath('prog-cloud-ops', userDataPath)
      const mirrorJson = JSON.parse(await readFile(mirrorPath, 'utf8'))
      expect(mirrorJson.phase).toBe(store.getProgram('prog-cloud-ops')?.manifest.phase)
    } finally {
      db.close()
    }
  })
})
