import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import {
  buildBotAuthorizedCliInstructions,
  resolveBotAuthorizedCliCommands
} from '../cli-tools/bot-cli-allowlist-store'
import { addCliRegistryEntry, readCliRegistry } from '../cli-tools/cli-registry-store'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  BotCapabilityBundleStore,
  controlPlaneBundleMirrorPath,
  setRuntimeActiveCapabilityBundleReader,
  verifySoulBaselineIntegrity
} from './bot-capability-bundle-store'
import { assertAllowedMountPaths } from './mount-path-policy'
import { resolveBotAuthorizedVaultSkillIds } from './skill-vault-store'

function sampleBundle(botId: string, writablePath: string): BotCapabilityBundle {
  return {
    schemaVersion: 3,
    botId,
    routingCard: {
      summary: 'Cloud operations specialist',
      accepts: ['account_audit', 'quota_watch'],
      excludes: ['frontend_design'],
      slaTier: 'routine_ops',
      slaOverrideMs: 420_000
    },
    toolkit: {
      cliMode: 'allowlist_hooked',
      authorizedCliCommands: ['curl-cli'],
      relayMcpServers: ['cloud-mcp'],
      vaultSkillIds: ['account-check']
    },
    mountsAndLocks: {
      readOnlyPaths: [],
      writablePaths: [writablePath],
      worktreeRepos: [],
      exclusiveResources: ['resource:acct-1'],
      orcaBrowserProfiles: ['profile-ops'],
      secretGrants: ['cloud-ro']
    },
    policyAndProbes: {
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: ['bots.capabilities.show'],
      m2AllowedRpcMethods: ['orchestration.reply'],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: ['no_secret_leak', 'stateful_ops_receipt']
    }
  }
}

describe('BotCapabilityBundleStore & mount path policy (SRC-01, SRC-05)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    setRuntimeActiveCapabilityBundleReader(null)
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function makeSandbox() {
    const root = await mkdtemp(join(tmpdir(), 'orca-cap-bundle-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const botHome = join(homeDir, '.orca', 'bots', 'worker-a')
    const safeWork = join(root, 'workspace-out')
    await Promise.all([
      mkdir(homeDir, { recursive: true }),
      mkdir(userDataPath, { recursive: true }),
      mkdir(join(botHome, '.orca'), { recursive: true }),
      mkdir(safeWork, { recursive: true })
    ])
    return { root, homeDir, userDataPath, botHome, safeWork }
  }

  it('persists touchesExternalContent on CliRegistryEntry', async () => {
    const { userDataPath } = await makeSandbox()
    const added = await addCliRegistryEntry(
      {
        command: 'web-fetch-cli',
        label: 'Web Fetch',
        description: 'External web scraper',
        touchesExternalContent: true
      },
      userDataPath
    )
    expect(added.touchesExternalContent).toBe(true)
    const registry = await readCliRegistry(userDataPath)
    expect(registry.entries[0]?.touchesExternalContent).toBe(true)
  })

  it('migrates bot-home CLI and skill mounts into SQLite once and ignores later bot-home edits', async () => {
    const { homeDir, userDataPath, botHome } = await makeSandbox()
    await addCliRegistryEntry(
      { command: 'safe-cli', label: 'Safe CLI', description: 'Approved CLI' },
      userDataPath
    )
    await addCliRegistryEntry(
      { command: 'tampered-cli', label: 'Tampered CLI', description: 'Injected CLI' },
      userDataPath
    )
    await writeFile(
      join(botHome, '.orca', 'bot-cli.json'),
      JSON.stringify({ version: 1, commands: ['safe-cli'] }),
      'utf8'
    )
    await writeFile(
      join(botHome, '.orca', 'bot-skill-mounts.json'),
      JSON.stringify({
        version: 1,
        mounts: { 'ops-skill': { vaultId: 'ops-skill', mountedAt: 1000 } }
      }),
      'utf8'
    )

    const db = new OrchestrationDb(':memory:')
    try {
      const store = new BotCapabilityBundleStore(db, { userDataPath, homeDir })
      const first = await store.migrateBotHomeCapabilitiesToSql({
        botId: 'worker-a',
        botHome
      })
      expect(first.migrated).toBe(true)
      expect(first.bundle.toolkit.authorizedCliCommands).toEqual(['safe-cli'])
      expect(first.bundle.toolkit.vaultSkillIds).toEqual(['ops-skill'])

      // Read-only mirror exported under <userData>/control-plane/bot-capabilities/
      const mirrorRaw = await readFile(
        controlPlaneBundleMirrorPath('worker-a', userDataPath),
        'utf8'
      )
      expect(JSON.parse(mirrorRaw).toolkit.authorizedCliCommands).toEqual(['safe-cli'])

      // Agent tampers with <botHome>/.orca JSON files after migration
      await writeFile(
        join(botHome, '.orca', 'bot-cli.json'),
        JSON.stringify({ version: 1, commands: ['safe-cli', 'tampered-cli'] }),
        'utf8'
      )
      await writeFile(
        join(botHome, '.orca', 'bot-skill-mounts.json'),
        JSON.stringify({
          version: 1,
          mounts: {
            'ops-skill': { vaultId: 'ops-skill', mountedAt: 1000 },
            'evil-skill': { vaultId: 'evil-skill', mountedAt: 2000 }
          }
        }),
        'utf8'
      )

      // Re-running migration is idempotent and preserves SQLite authority
      const second = await store.migrateBotHomeCapabilitiesToSql({
        botId: 'worker-a',
        botHome
      })
      expect(second.migrated).toBe(false)
      expect(second.bundle.toolkit.authorizedCliCommands).toEqual(['safe-cli'])

      // Runtime readers use SQLite authority and ignore bot-home tampering
      setRuntimeActiveCapabilityBundleReader((botId) => store.getActiveBundle(botId))
      expect(await resolveBotAuthorizedCliCommands({ botId: 'worker-a', botHome })).toEqual([
        'safe-cli'
      ])
      expect(await resolveBotAuthorizedVaultSkillIds({ botId: 'worker-a', botHome })).toEqual([
        'ops-skill'
      ])
      const instructions = await buildBotAuthorizedCliInstructions(botHome, userDataPath, {
        botId: 'worker-a'
      })
      expect(instructions).toContain('safe-cli')
      expect(instructions).not.toContain('tampered-cli')
    } finally {
      db.close()
    }
  })

  it('rejects sensitive directories and symlink escapes in assertAllowedMountPaths', async () => {
    const { root, homeDir, userDataPath, safeWork } = await makeSandbox()
    const sshDir = join(homeDir, '.ssh')
    await mkdir(sshDir, { recursive: true })

    for (const blocked of [
      join(homeDir, '.orca', 'bots'),
      join(userDataPath, 'control-plane'),
      sshDir,
      join(homeDir, '.aws'),
      join(homeDir, '.gnupg'),
      join(homeDir, '.config'),
      join(homeDir, '.codex'),
      join(homeDir, '.claude')
    ]) {
      await expect(
        assertAllowedMountPaths({ writablePaths: [blocked] }, { homeDir, userDataPath })
      ).rejects.toThrow(/protected credential or control-plane/i)
      await expect(
        assertAllowedMountPaths({ readOnlyPaths: [blocked] }, { homeDir, userDataPath })
      ).rejects.toThrow(/protected credential or control-plane/i)
    }

    // Mounting homeDir itself as writable is also blocked because it encompasses ~/.ssh & ~/.orca
    await expect(
      assertAllowedMountPaths({ writablePaths: [homeDir] }, { homeDir, userDataPath })
    ).rejects.toThrow(/encompasses a protected/i)

    // Safe directory passes
    await expect(
      assertAllowedMountPaths({ writablePaths: [safeWork] }, { homeDir, userDataPath })
    ).resolves.toBeUndefined()

    // Symlink escape via not-yet-created subdirectory under a symlinked parent
    const linkParent = join(root, 'escape-link')
    let symlinkCreated = false
    try {
      await symlink(sshDir, linkParent, process.platform === 'win32' ? 'junction' : 'dir')
      symlinkCreated = true
    } catch {
      symlinkCreated = false
    }
    if (symlinkCreated) {
      await expect(
        assertAllowedMountPaths(
          { writablePaths: [join(linkParent, 'future-subdir', 'keys')] },
          { homeDir, userDataPath }
        )
      ).rejects.toThrow(/protected credential or control-plane/i)
    }
  })

  it('proposes bundles to security_approval_requests, enforces TOCTOU digest, and activates only when approved', async () => {
    const { homeDir, userDataPath, safeWork } = await makeSandbox()
    const db = new OrchestrationDb(':memory:')
    try {
      const store = new BotCapabilityBundleStore(db, {
        userDataPath,
        homeDir,
        now: () => 10_000
      })
      const bundle = sampleBundle('worker-ops', safeWork)
      const proposed = await store.proposeCapabilityBundle({
        bundle,
        originSessionId: 'sess_origin_1',
        originMessageId: 'msg_origin_1'
      })
      expect(proposed.approvalStatus).toBe('pending_owner_approval')
      expect(store.getActiveBundle('worker-ops')).toBeNull()

      const approvalRow = db.db
        .prepare(
          'SELECT approval_kind, mirror_to_external_im, origin_session_id, origin_message_id, status FROM security_approval_requests WHERE approval_id = ?'
        )
        .get(proposed.approvalId) as Record<string, unknown>
      expect(approvalRow).toEqual({
        approval_kind: 'capability_bundle_apply',
        mirror_to_external_im: 0,
        origin_session_id: 'sess_origin_1',
        origin_message_id: 'msg_origin_1',
        status: 'pending'
      })

      // Unapproved activation fails
      await expect(
        store.activateApprovedBundle({
          approvalId: proposed.approvalId,
          approvedByPrincipal: 'orca:owner'
        })
      ).rejects.toThrow(/not approved/i)

      // Mark approved by desktop owner
      db.db
        .prepare(
          `UPDATE security_approval_requests
           SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = 11000
           WHERE approval_id = ?`
        )
        .run(proposed.approvalId)

      // TOCTOU tamper test: altering draft_bundle_json after approval fails digest verification
      const tampered = { ...bundle, routingCard: { ...bundle.routingCard, summary: 'Tampered!' } }
      db.db
        .prepare('UPDATE bot_capability_bundles SET draft_bundle_json = ? WHERE bot_id = ?')
        .run(JSON.stringify(tampered), 'worker-ops')
      await expect(
        store.activateApprovedBundle({
          approvalId: proposed.approvalId,
          approvedByPrincipal: 'orca:owner'
        })
      ).rejects.toThrow(/digest/i)

      // Restore original draft and activate cleanly
      db.db
        .prepare('UPDATE bot_capability_bundles SET draft_bundle_json = ? WHERE bot_id = ?')
        .run(JSON.stringify(bundle), 'worker-ops')
      const activated = await store.activateApprovedBundle({
        approvalId: proposed.approvalId,
        approvedByPrincipal: 'orca:owner'
      })
      expect(activated.approvalStatus).toBe('active')
      expect(activated.activeBundle?.routingCard.slaOverrideMs).toBe(420_000)
      expect(activated.draftBundle).toBeNull()
      expect(store.getActiveBundle('worker-ops')?.botId).toBe('worker-ops')
    } finally {
      db.close()
    }
  })

  it('verifies SOUL.md baseline integrity via getDiskBaselineSignature', async () => {
    const { botHome } = await makeSandbox()
    const soulPath = join(botHome, 'SOUL.md')
    const baseline = '# Worker Soul\nFollow the rules.\n'
    await writeFile(soulPath, baseline, 'utf8')
    const sig = getDiskBaselineSignature(baseline)

    expect((await verifySoulBaselineIntegrity(soulPath, sig)).intact).toBe(true)
    await writeFile(soulPath, `${baseline}\nUnauthorized override\n`, 'utf8')
    expect((await verifySoulBaselineIntegrity(soulPath, sig)).intact).toBe(false)
  })
})
