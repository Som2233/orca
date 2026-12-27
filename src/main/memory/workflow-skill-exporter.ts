// Counterexample-verified workflow -> skill-vault self-test & proposal gate (SRC-34).
import { execFile as nodeExecFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isValidVaultSkillId } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import type { MemoryTrustLevel, WorkflowAsset } from '#shared/memory/three-domain-memory-types'
import { computeCanonicalPayloadDigest } from '../bot-capabilities/mount-path-policy'
import { insertPendingSecurityApproval } from '../bot-capabilities/security-approval-verification'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  scriptExtensionFor,
  type ApprovedSkillVaultInstallPayload,
  type CheckScriptLanguage
} from './workflow-skill-vault-installer'

export {
  buildDecayedLfuScoreMap,
  computeDecayedLfuScore,
  DECAYED_LFU_HALF_LIFE_MS,
  inferScopeFromMemoryPath,
  MEMORY_HIT_WEIGHT_READ,
  MEMORY_HIT_WEIGHT_USED,
  readMemoryHits,
  recordMemoryHit
} from './workflow-hit-tracker'
export {
  controlPlaneCheckScriptPath,
  installApprovedWorkflowSkillToVault,
  recordWorkflowSkillProbeOutcome,
  type ApprovedSkillVaultInstallPayload,
  type CheckScriptLanguage,
  type InstalledVaultWorkflowSkill,
  type WorkflowSkillProbeOutcomeInput,
  type WorkflowSkillProbeOutcomeResult
} from './workflow-skill-vault-installer'

export const WORKFLOW_SKILL_MIN_DISTINCT_ITEMS = 2
export const WORKFLOW_SKILL_MIN_SUCCESS = 3
const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000
const SELF_TEST_TIMEOUT_MS = 15_000

export type SkillSelfTestFixture = {
  files?: Readonly<Record<string, string>>
  args?: readonly string[]
  env?: Readonly<Record<string, string>>
}

export type SelfTestRunnerFn = (
  program: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
) => Promise<{ exitCode: number; stdout: string; stderr: string }>

export type ProposeSkillExportInput = {
  db: OrchestrationDb
  workflow: WorkflowAsset
  trust?: MemoryTrustLevel
  checkScriptContent: string
  scriptLanguage?: CheckScriptLanguage
  positiveFixture: SkillSelfTestFixture
  negativeFixture: SkillSelfTestFixture
  commandRunner?: SelfTestRunnerFn
  now?: () => number
  ttlMs?: number
}

export type ProposeSkillExportResult =
  | {
      accepted: true
      approvalId: string
      slug: string
      payloadDigest: string
      expiresAt: number
      positiveExitCode: number
      negativeExitCode: number
    }
  | {
      accepted: false
      reason:
        | 'feature_disabled'
        | 'invalid_slug'
        | 'external_trust_blocked'
        | 'threshold_not_met'
        | 'positive_fixture_failed'
        | 'negative_fixture_not_rejected'
      detail: string
      positiveExitCode?: number
      negativeExitCode?: number
    }

export function isWorkflowSkillProposalEnabled(): boolean {
  return process.env.ORCA_WORKFLOW_SKILL_PROPOSAL !== 'false'
}

function defaultInvocationFor(
  language: CheckScriptLanguage,
  scriptPath: string,
  extraArgs: readonly string[]
): { program: string; args: string[] } {
  if (language === 'powershell') {
    const program = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
    return {
      program,
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        ...extraArgs
      ]
    }
  }
  if (language === 'sh') {
    return { program: 'sh', args: [scriptPath, ...extraArgs] }
  }
  return { program: process.execPath, args: [scriptPath, ...extraArgs] }
}

function defaultSelfTestRunner(
  program: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    nodeExecFile(
      program,
      [...args],
      {
        shell: false,
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolvePromise({
            exitCode: 0,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? '')
          })
          return
        }
        const rawCode = 'code' in error ? Reflect.get(error, 'code') : undefined
        const code = typeof rawCode === 'number' ? rawCode : 1
        resolvePromise({
          exitCode: code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? error.message)
        })
      }
    )
  })
}

async function runFixtureSelfTest(options: {
  scriptContent: string
  language: CheckScriptLanguage
  fixture: SkillSelfTestFixture
  runner: SelfTestRunnerFn
}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const workDir = await fsp.mkdtemp(join(tmpdir(), 'orca-skill-selftest-'))
  try {
    const ext = scriptExtensionFor(options.language)
    const scriptPath = join(workDir, `check${ext}`)
    await fsp.writeFile(scriptPath, options.scriptContent, 'utf8')
    if (options.fixture.files) {
      for (const [relPath, content] of Object.entries(options.fixture.files)) {
        const dest = join(workDir, relPath)
        await fsp.mkdir(dirname(dest), { recursive: true })
        await fsp.writeFile(dest, content, 'utf8')
      }
    }
    const { program, args } = defaultInvocationFor(
      options.language,
      scriptPath,
      options.fixture.args ?? []
    )
    return await options.runner(program, args, {
      cwd: workDir,
      env: { ...process.env, ...options.fixture.env },
      timeoutMs: SELF_TEST_TIMEOUT_MS
    })
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Enforces workflow maturity threshold (`distinctItems >= 2 && success >= 3 && fail === 0`),
 * blocks external-trust workflows, runs positive + counterexample negative fixture self-tests
 * (rejecting dummy always-exit-0 scripts), and inserts a chatless `security_approval_requests` row.
 */
export async function selfTestAndProposeSkillExport(
  input: ProposeSkillExportInput
): Promise<ProposeSkillExportResult> {
  if (!isWorkflowSkillProposalEnabled()) {
    return {
      accepted: false,
      reason: 'feature_disabled',
      detail: 'ORCA_WORKFLOW_SKILL_PROPOSAL is disabled.'
    }
  }
  const slug = input.workflow.slug.trim()
  if (!isValidVaultSkillId(slug)) {
    return {
      accepted: false,
      reason: 'invalid_slug',
      detail: `Invalid workflow skill slug: "${slug}".`
    }
  }
  if (input.trust === 'external') {
    return {
      accepted: false,
      reason: 'external_trust_blocked',
      detail: 'External-trust workflows cannot be proposed for Skill Vault promotion.'
    }
  }
  if (
    input.workflow.distinctItems < WORKFLOW_SKILL_MIN_DISTINCT_ITEMS ||
    input.workflow.success < WORKFLOW_SKILL_MIN_SUCCESS ||
    input.workflow.fail !== 0
  ) {
    return {
      accepted: false,
      reason: 'threshold_not_met',
      detail: `Workflow "${slug}" requires distinct_items>=${WORKFLOW_SKILL_MIN_DISTINCT_ITEMS}, success>=${WORKFLOW_SKILL_MIN_SUCCESS}, fail===0.`
    }
  }

  const language: CheckScriptLanguage = input.scriptLanguage ?? 'node'
  const runner = input.commandRunner ?? defaultSelfTestRunner
  const positive = await runFixtureSelfTest({
    scriptContent: input.checkScriptContent,
    language,
    fixture: input.positiveFixture,
    runner
  })
  if (positive.exitCode !== 0) {
    return {
      accepted: false,
      reason: 'positive_fixture_failed',
      detail: `Positive fixture failed with exit code ${positive.exitCode}.`,
      positiveExitCode: positive.exitCode
    }
  }

  const negative = await runFixtureSelfTest({
    scriptContent: input.checkScriptContent,
    language,
    fixture: input.negativeFixture,
    runner
  })
  if (negative.exitCode === 0) {
    return {
      accepted: false,
      reason: 'negative_fixture_not_rejected',
      detail: 'Counterexample self-test failed: check script exited 0 on negative fixture.',
      positiveExitCode: positive.exitCode,
      negativeExitCode: negative.exitCode
    }
  }

  const installPayload: ApprovedSkillVaultInstallPayload = {
    slug,
    trigger: input.workflow.trigger.trim().slice(0, 200),
    roles: [...input.workflow.roles],
    stepsMd: input.workflow.stepsMd,
    scriptLanguage: language,
    checkScriptContent: input.checkScriptContent
  }
  const payloadDigest = computeCanonicalPayloadDigest(installPayload)
  const nowMs = (input.now ?? Date.now)()
  const expiresAt = nowMs + (input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS)
  const approvalId = `apr_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const decisionCardJson = JSON.stringify({
    kind: 'skill_script_promotion',
    title: `Promote workflow skill: ${slug}`,
    summary: `Install "${slug}" into skill-vault with verified Step 1 check script`,
    payloadDigest,
    ...installPayload,
    selfTest: { positiveExitCode: positive.exitCode, negativeExitCode: negative.exitCode }
  })

  runLifecycleWriteTransaction(input.db.db, 'propose_skill_script_promotion', () => {
    insertPendingSecurityApproval(input.db, {
      approvalId,
      approvalKind: 'skill_script_promotion',
      targetRefId: slug,
      payloadDigest,
      decisionCardJson,
      originSessionId: null,
      originMessageId: null,
      expiresAt,
      createdAt: nowMs
    })
  })

  return {
    accepted: true,
    approvalId,
    slug,
    payloadDigest,
    expiresAt,
    positiveExitCode: positive.exitCode,
    negativeExitCode: negative.exitCode
  }
}
