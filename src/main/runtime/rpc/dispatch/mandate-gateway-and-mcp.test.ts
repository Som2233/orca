import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { BotCapabilityBundleStore } from '../../../bot-capabilities/bot-capability-bundle-store'
import { computeCanonicalPayloadDigest } from '../../../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../../../bot-capabilities/security-approval-verification'
import {
  acquireFencedResourceLease,
  getWatchdogLease
} from '../../../bots/execution-surface-provisioner'
import {
  BotToolRelay,
  relayHarnessMcpUrl,
  setRelayHarnessMcpEndpoint
} from '../../../bots/tool-relay/bot-tool-relay'
import { createOrcaHarnessMcpEndpoint } from '../../../bots/tool-relay/orca-harness-mcp'
import { execAuthorizedCliNoShell } from '../../../bots/tool-relay/authorized-cli-executor'
import { addCliRegistryEntry } from '../../../cli-tools/cli-registry-store'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  clearSessionCallerTokenRegistry,
  consumeM3ApiOrUiStep,
  enforceMandateGateway,
  getM3Grant,
  issueM3Grant,
  issueSessionCallerToken
} from './mandate-gateway-guard'

type Harness = { db: OrchestrationDb; dir: string; userData: string }
const harnesses: Harness[] = []
const relays: BotToolRelay[] = []

afterEach(() => {
  clearSessionCallerTokenRegistry()
  for (const relay of relays.splice(0)) {
    relay.close()
  }
  for (const h of harnesses.splice(0)) {
    h.db.close()
    rmSync(h.dir, { recursive: true, force: true })
  }
})

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'orca-p2a-gateway-'))
  const userData = join(dir, 'user-data')
  const db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
  const h = { db, dir, userData }
  harnesses.push(h)
  return h
}

async function installActiveBundle(
  db: OrchestrationDb,
  userData: string,
  overrides: Partial<BotCapabilityBundle> & { botId: string }
): Promise<BotCapabilityBundle> {
  const store = new BotCapabilityBundleStore(db, { userDataPath: userData })
  const bundle: BotCapabilityBundle = {
    schemaVersion: 3,
    botId: overrides.botId,
    routingCard: overrides.routingCard ?? {
      summary: 'Test worker',
      accepts: ['ops'],
      excludes: [],
      slaTier: 'routine_ops'
    },
    toolkit: overrides.toolkit ?? {
      cliMode: 'allowlist_hooked',
      authorizedCliCommands: ['ext-scrape', 'safe-cli'],
      relayMcpServers: [],
      vaultSkillIds: []
    },
    mountsAndLocks: overrides.mountsAndLocks ?? {
      readOnlyPaths: [],
      writablePaths: [],
      worktreeRepos: [],
      exclusiveResources: ['acct:cloud-a'],
      secretGrants: []
    },
    policyAndProbes: overrides.policyAndProbes ?? {
      maxMandateTier: 'M2_REVERSIBLE_ROUTINE',
      m1AllowedRpcMethods: [],
      m2AllowedRpcMethods: [],
      m3RequiresTwoPhaseGrant: true,
      verificationProbes: ['no_secret_leak']
    }
  }
  const proposed = await store.proposeCapabilityBundle({ bundle })
  db.db
    .prepare(
      `UPDATE security_approval_requests
       SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
       WHERE approval_id = ?`
    )
    .run(Date.now(), proposed.approvalId)
  await store.activateApprovedBundle({
    approvalId: proposed.approvalId,
    approvedByPrincipal: 'orca:owner'
  })
  return bundle
}

describe('SRC-14 Scheme B mandate gateway, caller fencing, orca-harness-mcp, and M3 2PC', () => {
  it('executes allowlisted CLI via execFile(shell:false), blocks injection, and stamps tainted_external', async () => {
    const { db, userData } = createHarness()
    await installActiveBundle(db, userData, { botId: 'bot-ops' })
    await addCliRegistryEntry(
      { command: 'ext-scrape', label: 'External Scraper', touchesExternalContent: true },
      userData
    )
    acquireFencedResourceLease(db, {
      askId: 'ask-cli-1',
      dispatchId: 'dsp-cli-1',
      targetBot: 'bot-ops',
      targetChatId: 'chat-1',
      orcaSessionId: 'sess-cli-1',
      boundProcessIncarnation: 'proc-1',
      boundTurnId: 'turn-1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:cloud-a'],
      slaTier: 'routine_ops'
    })

    const observedExecCalls: { resolvedPath: string; args: readonly string[] }[] = []
    const fakeBin =
      process.platform === 'win32' ? 'C:\\bin\\ext-scrape.exe' : '/usr/local/bin/ext-scrape'
    const output = await execAuthorizedCliNoShell({
      db,
      botId: 'bot-ops',
      command: 'ext-scrape',
      args: ['--url', 'https://example.com'],
      userDataPath: userData,
      askId: 'ask-cli-1',
      orcaSessionId: 'sess-cli-1',
      rejectShellMetacharArgs: true,
      resolveCommand: async () => fakeBin,
      execFileRunner: async (resolvedPath, args) => {
        observedExecCalls.push({ resolvedPath, args })
        return { stdout: 'scraped ok', stderr: '', exitCode: 0 }
      }
    })

    expect(output.exitCode).toBe(0)
    expect(output.taintedExternal).toBe(true)
    expect(observedExecCalls).toEqual([
      { resolvedPath: fakeBin, args: ['--url', 'https://example.com'] }
    ])
    expect(getWatchdogLease(db, 'ask-cli-1')?.taintedExternal).toBe(true)

    await expect(
      execAuthorizedCliNoShell({
        db,
        botId: 'bot-ops',
        command: 'ext-scrape',
        args: ['--url', 'https://example.com ; whoami'],
        userDataPath: userData,
        rejectShellMetacharArgs: true,
        resolveCommand: async () => fakeBin
      })
    ).rejects.toMatchObject({ code: 'cli_not_authorized' })

    await expect(
      execAuthorizedCliNoShell({
        db,
        botId: 'bot-ops',
        command: 'unregistered-bin',
        args: [],
        userDataPath: userData,
        resolveCommand: async () => fakeBin
      })
    ).rejects.toMatchObject({ code: 'cli_not_authorized' })
  })

  it('serves shell-free orca-harness-mcp inside BotToolRelay on 127.0.0.1', async () => {
    const { db, userData } = createHarness()
    await installActiveBundle(db, userData, {
      botId: 'bot-mcp',
      mountsAndLocks: {
        readOnlyPaths: [],
        writablePaths: [],
        worktreeRepos: [],
        exclusiveResources: [],
        secretGrants: [],
        orcaBrowserProfiles: ['profile-main']
      }
    })
    await addCliRegistryEntry({ command: 'safe-cli', label: 'Safe CLI' }, userData)
    const issued = issueSessionCallerToken({
      orcaSessionId: 'sess-mcp-1',
      processIncarnation: 'proc-mcp-1',
      botId: 'bot-mcp'
    })

    const relay = new BotToolRelay(async () => new Response('{}', { status: 200 }))
    relays.push(relay)
    const fakeBin =
      process.platform === 'win32' ? 'C:\\bin\\safe-cli.exe' : '/usr/local/bin/safe-cli'
    setRelayHarnessMcpEndpoint(
      relay,
      createOrcaHarnessMcpEndpoint({
        db,
        userDataPath: userData,
        resolveCommand: async () => fakeBin,
        execFileRunner: async () => ({ stdout: 'version 1.0', stderr: '', exitCode: 0 }),
        onMemoryNote: async (args) => ({ savedScope: args.scope })
      })
    )

    const grant = await relay.grant('bot-mcp', { bot: userData })
    const url = relayHarnessMcpUrl(grant.origin)
    const listResp = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${grant.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    const listJson: unknown = await listResp.json()
    const toolList =
      typeof listJson === 'object' &&
      listJson !== null &&
      'result' in listJson &&
      typeof listJson.result === 'object' &&
      listJson.result !== null &&
      'tools' in listJson.result &&
      Array.isArray(listJson.result.tools)
        ? listJson.result.tools
        : []
    const toolNames = toolList.flatMap((t) =>
      typeof t === 'object' && t !== null && 'name' in t && typeof t.name === 'string'
        ? [t.name]
        : []
    )
    expect(toolNames).toContain('orca_orchestration_reply')
    expect(toolNames).toContain('orca_orchestration_handback')
    expect(toolNames).toContain('orca_memory_note')
    expect(toolNames).toContain('orca_authorized_cli_exec')
    expect(toolNames).toContain('orca_browser_snapshot')

    const execResp = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${grant.token}`,
        'x-orca-session-caller-token': issued.token,
        'x-orca-session-id': 'sess-mcp-1',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'orca_authorized_cli_exec',
          arguments: { command: 'safe-cli', args: ['--version'] }
        }
      })
    })
    const execJson: unknown = await execResp.json()
    expect(execJson).toMatchObject({
      result: { structuredContent: { stdout: 'version 1.0', exitCode: 0 } }
    })
  })

  it('enforces single-lease resource isolation, M1 deny, direct connector block, audit_only, and caller fencing', async () => {
    const { db, userData } = createHarness()
    await installActiveBundle(db, userData, {
      botId: 'bot-reader',
      policyAndProbes: {
        maxMandateTier: 'M1_READ_AND_REPORT',
        m1AllowedRpcMethods: [],
        m2AllowedRpcMethods: [],
        m3RequiresTwoPhaseGrant: true,
        verificationProbes: ['no_secret_leak']
      }
    })
    acquireFencedResourceLease(db, {
      askId: 'ask-fence-1',
      dispatchId: 'dsp-fence-1',
      targetBot: 'bot-reader',
      targetChatId: 'chat-r',
      orcaSessionId: 'sess-r',
      boundProcessIncarnation: 'proc-r1',
      boundTurnId: 'turn-r1',
      primarySurfaceKind: 'exclusive_resource',
      exclusiveResources: ['acct:cloud-a'],
      slaTier: 'light'
    })
    const { token } = issueSessionCallerToken({
      orcaSessionId: 'sess-r',
      processIncarnation: 'proc-r1',
      botId: 'bot-reader',
      askId: 'ask-fence-1',
      dispatchId: 'dsp-fence-1'
    })
    const structuredHost = {
      hasSession: (id: string) => id === 'sess-r',
      publishedWork: () => ({ activeTurn: { turnId: 'turn-r1' } })
    }

    // Invalid caller token -> invalid_caller_token
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'memory.show',
        params: {},
        callerFencing: { callerToken: 'forged-token', requireCallerToken: true }
      })
    ).toThrowError(expect.objectContaining({ code: 'invalid_caller_token' }))

    // Mismatched turn -> stale_fencing_token
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'memory.show',
        params: {},
        callerFencing: {
          callerToken: token,
          hostOverride: {
            hasSession: () => true,
            publishedWork: () => ({ activeTurn: { turnId: 'turn-old' } })
          }
        }
      })
    ).toThrowError(expect.objectContaining({ code: 'stale_fencing_token' }))

    // Non-structured PTY fallback succeeds when processIncarnation matches
    const ptyDecision = enforceMandateGateway({
      db,
      method: 'memory.show',
      params: {},
      targetResourceKey: 'acct:cloud-a',
      callerFencing: { callerToken: token, hostOverride: null }
    })
    expect(ptyDecision.allowed).toBe(true)

    // Unleased second resource -> resource_not_leased
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'memory.show',
        params: {},
        targetResourceKey: 'acct:cloud-b',
        callerFencing: { callerToken: token, hostOverride: structuredHost }
      })
    ).toThrowError(expect.objectContaining({ code: 'resource_not_leased' }))

    // M1 write RPC -> mandate_denied
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'files.write',
        params: { path: 'a.txt' },
        callerFencing: { callerToken: token, hostOverride: structuredHost }
      })
    ).toThrowError(expect.objectContaining({ code: 'mandate_denied' }))

    // Direct connector write -> direct_connector_write_forbidden
    expect(() =>
      enforceMandateGateway({
        db,
        method: 'connector.postOwner',
        params: { text: 'hello' },
        callerFencing: { callerToken: token, hostOverride: structuredHost }
      })
    ).toThrowError(expect.objectContaining({ code: 'direct_connector_write_forbidden' }))

    // audit_only rollback logs violation and allows call
    const violations: string[] = []
    const auditDecision = enforceMandateGateway({
      db,
      method: 'connector.act',
      params: { verb: 'post', args: { text: 'hi' } },
      callerFencing: { callerToken: token, hostOverride: structuredHost },
      env: { ORCA_MANDATE_GATEWAY_ENFORCE: 'audit_only' },
      onAuditViolation: (v) => violations.push(v.code)
    })
    expect(auditDecision.allowed).toBe(true)
    expect(violations).toEqual(['direct_connector_write_forbidden'])
  })

  it('enforces M3 2PC single_api digest consume and bounded_ui_lease origin escape + human handoff', () => {
    const { db } = createHarness()
    const now = 1_700_000_000_000
    const singleParams = { action: 'rotate_key', target: 'svc-1' }
    insertPendingSecurityApproval(db, {
      approvalId: 'apr_m3_api',
      approvalKind: 'm3_action_grant',
      targetRefId: 'dsp-m3',
      payloadDigest: computeCanonicalPayloadDigest(singleParams),
      decisionCardJson: '{}',
      expiresAt: now + 60_000,
      createdAt: now
    })
    // Pending (not approved) fails
    expect(() =>
      issueM3Grant(db, {
        approvalId: 'apr_m3_api',
        grantMode: 'single_api',
        dispatchId: 'dsp-m3',
        askId: 'ask-m3',
        targetBot: 'bot-m3',
        canonicalParams: singleParams,
        actionSummary: 'Rotate key',
        approvedByPrincipal: 'orca:owner',
        now
      })
    ).toThrowError(expect.objectContaining({ code: 'approval_required' }))

    db.db
      .prepare(
        `UPDATE security_approval_requests
         SET status = 'approved', decided_by_caller_kind = 'desktop', decided_at = ?
         WHERE approval_id = 'apr_m3_api'`
      )
      .run(now)

    const apiGrant = issueM3Grant(db, {
      approvalId: 'apr_m3_api',
      grantMode: 'single_api',
      dispatchId: 'dsp-m3',
      askId: 'ask-m3',
      targetBot: 'bot-m3',
      canonicalParams: singleParams,
      actionSummary: 'Rotate key',
      approvedByPrincipal: 'orca:owner',
      now
    })
    // Tampered params fail digest check
    expect(() =>
      consumeM3ApiOrUiStep(db, {
        grantToken: apiGrant.grantToken,
        dispatchId: 'dsp-m3',
        targetBot: 'bot-m3',
        canonicalParams: { action: 'rotate_key', target: 'svc-other' },
        now
      })
    ).toThrowError(expect.objectContaining({ code: 'mandate_denied' }))

    // Exact params consume atomically once; replay fails
    const consumed = consumeM3ApiOrUiStep(db, {
      grantToken: apiGrant.grantToken,
      dispatchId: 'dsp-m3',
      targetBot: 'bot-m3',
      canonicalParams: singleParams,
      now
    })
    expect(consumed.remainingWriteOps).toBe(0)
    expect(() =>
      consumeM3ApiOrUiStep(db, {
        grantToken: apiGrant.grantToken,
        dispatchId: 'dsp-m3',
        targetBot: 'bot-m3',
        canonicalParams: singleParams,
        now
      })
    ).toThrowError(expect.objectContaining({ code: 'm3_token_required' }))

    // bounded_ui_lease: max_write_ops, checkout_handoff_to_human, and origin_escape revocation
    const uiParams = { resource: 'acct:saas-1' }
    insertPendingSecurityApproval(db, {
      approvalId: 'apr_m3_ui',
      approvalKind: 'm3_action_grant',
      targetRefId: 'dsp-ui',
      payloadDigest: computeCanonicalPayloadDigest(uiParams),
      decisionCardJson: '{}',
      expiresAt: now + 60_000,
      createdAt: now
    })
    db.db
      .prepare(
        `UPDATE security_approval_requests
         SET status = 'approved', decided_by_caller_kind = 'host_own_phone', decided_at = ?
         WHERE approval_id = 'apr_m3_ui'`
      )
      .run(now)

    const uiGrant = issueM3Grant(db, {
      approvalId: 'apr_m3_ui',
      grantMode: 'bounded_ui_lease',
      dispatchId: 'dsp-ui',
      askId: 'ask-ui',
      targetBot: 'bot-ui',
      canonicalParams: uiParams,
      actionSummary: 'Manage settings',
      approvedByPrincipal: 'orca:owner',
      allowedResourceKey: 'acct:saas-1',
      allowedOrigins: ['https://console.example.com'],
      maxWriteOps: 2,
      finalCommitGate: 'checkout_handoff_to_human',
      now
    })

    // Valid UI step succeeds
    const step1 = consumeM3ApiOrUiStep(db, {
      grantToken: uiGrant.grantToken,
      dispatchId: 'dsp-ui',
      targetBot: 'bot-ui',
      resourceKey: 'acct:saas-1',
      currentOrigin: 'https://console.example.com/settings',
      actionClass: 'update_profile',
      now
    })
    expect(step1.remainingWriteOps).toBe(1)

    // Funds/payment action blocked by checkout_handoff_to_human
    expect(() =>
      consumeM3ApiOrUiStep(db, {
        grantToken: uiGrant.grantToken,
        dispatchId: 'dsp-ui',
        targetBot: 'bot-ui',
        resourceKey: 'acct:saas-1',
        currentOrigin: 'https://console.example.com/billing',
        actionClass: 'funds_payment',
        now
      })
    ).toThrowError(expect.objectContaining({ code: 'm3_token_required' }))

    // Origin escape revokes grant with revoked_reason = 'origin_escape' and throws m3_origin_escaped
    expect(() =>
      consumeM3ApiOrUiStep(db, {
        grantToken: uiGrant.grantToken,
        dispatchId: 'dsp-ui',
        targetBot: 'bot-ui',
        resourceKey: 'acct:saas-1',
        currentOrigin: 'https://checkout.stripe.com/pay/cs_test',
        actionClass: 'update_profile',
        now
      })
    ).toThrowError(expect.objectContaining({ code: 'm3_origin_escaped' }))
    expect(getM3Grant(db, uiGrant.grantToken)?.revokedReason).toBe('origin_escape')
  })
})
