// Individual zero-token Step 1 probe runner implementations (SRC-15).
import * as fsp from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type { z } from 'zod'
import type { ComposableProbeKind } from '#shared/bot-capabilities/bot-capabilities-types'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { containsSecretText } from '../../../../../shared/bots/bot-text-scan'
import type { DeliverableArtifactMetadata } from '../../../../../shared/native-chat/artifacts/deliverable-artifact-types'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.html',
  '.htm',
  '.log'
])
const PLACEHOLDER_PATTERN = /\b(?:TBD|TODO)\b|\[TBD\]|\[TODO\]/
const CONFLICT_MARKER_PATTERN = /^<{7}\s|^={7}$|^>{7}\s/m

export type StagedArtifactForProbe = DeliverableArtifactMetadata & {
  absolutePath: string
}

export type ProbeRemediationItem = {
  probe: ComposableProbeKind
  code: string
  message: string
}

export type SingleProbeOutcome = {
  probe: ComposableProbeKind
  passed: boolean
  remediations: ProbeRemediationItem[]
}

export type CommandRunnerFn = (
  program: string,
  args: readonly string[],
  options: { cwd?: string; timeoutMs: number }
) => Promise<{ exitCode: number; stdout: string; stderr: string }>

export type RunComposableStep1ProbesInput = {
  probes: readonly ComposableProbeKind[]
  replyBody: string
  artifacts?: readonly StagedArtifactForProbe[]
  requiredSections?: readonly string[]
  jsonSchema?: z.ZodTypeAny
  jsonPayload?: unknown
  statefulReceipt?: {
    requiredFields?: readonly string[]
    receiptData?: Record<string, unknown> | null
    evidenceArtifactPaths?: readonly string[]
  }
  worktreeCheck?: {
    changedFilePaths?: readonly string[]
    testCommand?: { program: string; args: readonly string[]; cwd?: string }
  }
  vaultSkillCheckScript?: {
    scriptPath: string
    program?: string
    args?: readonly string[]
    cwd?: string
  }
  userDataPath?: string
  platform?: NodeJS.Platform
  commandRunner?: CommandRunnerFn
}

async function readTextIfInspectable(filePath: string): Promise<string | null> {
  if (!TEXT_EXTENSIONS.has(extname(filePath).toLowerCase())) {
    return null
  }
  return fsp.readFile(filePath, 'utf8')
}

export async function runNoSecretLeakProbe(
  input: RunComposableStep1ProbesInput
): Promise<SingleProbeOutcome> {
  const remediations: ProbeRemediationItem[] = []
  if (containsSecretText(input.replyBody)) {
    remediations.push({
      probe: 'no_secret_leak',
      code: 'secret_in_reply_body',
      message: 'Reply body contains secret-like material (token, key, password, or cookie).'
    })
  }
  for (const artifact of input.artifacts ?? []) {
    const content = await readTextIfInspectable(artifact.absolutePath).catch(() => null)
    if (content && containsSecretText(content)) {
      remediations.push({
        probe: 'no_secret_leak',
        code: 'secret_in_artifact',
        message: `Artifact "${artifact.name}" contains secret-like material.`
      })
    }
  }
  return { probe: 'no_secret_leak', passed: remediations.length === 0, remediations }
}

export async function runArtifactNonEmptyCleanProbe(
  input: RunComposableStep1ProbesInput
): Promise<SingleProbeOutcome> {
  const remediations: ProbeRemediationItem[] = []
  const artifacts = input.artifacts ?? []
  if (
    artifacts.length === 0 &&
    (!input.replyBody.trim() || PLACEHOLDER_PATTERN.test(input.replyBody))
  ) {
    remediations.push({
      probe: 'artifact_non_empty_clean',
      code: 'empty_or_placeholder_output',
      message: 'Deliverable reply is empty or still contains [TBD]/TODO placeholders.'
    })
  }
  for (const artifact of artifacts) {
    const stat = await fsp.stat(artifact.absolutePath).catch(() => null)
    if (!stat || stat.size === 0) {
      remediations.push({
        probe: 'artifact_non_empty_clean',
        code: 'empty_artifact',
        message: `Deliverable artifact "${artifact.name}" is missing or empty.`
      })
      continue
    }
    const content = await readTextIfInspectable(artifact.absolutePath).catch(() => null)
    if (content !== null) {
      if (!content.trim() || PLACEHOLDER_PATTERN.test(content)) {
        remediations.push({
          probe: 'artifact_non_empty_clean',
          code: 'placeholder_in_artifact',
          message: `Deliverable artifact "${artifact.name}" contains [TBD]/TODO placeholders.`
        })
      }
      const artifactExt = extname(artifact.name).toLowerCase()
      if (artifactExt === '.md' || artifactExt === '.markdown' || artifactExt === '.txt') {
        for (const section of input.requiredSections ?? []) {
          if (!content.includes(section)) {
            remediations.push({
              probe: 'artifact_non_empty_clean',
              code: 'missing_required_section',
              message: `Deliverable artifact "${artifact.name}" is missing required section "${section}".`
            })
          }
        }
      }
    }
  }
  return { probe: 'artifact_non_empty_clean', passed: remediations.length === 0, remediations }
}

export async function runJsonSchemaProbe(
  input: RunComposableStep1ProbesInput
): Promise<SingleProbeOutcome> {
  const remediations: ProbeRemediationItem[] = []
  let candidate: unknown = input.jsonPayload
  if (candidate === undefined) {
    const jsonArtifact = (input.artifacts ?? []).find(
      (a) => extname(a.name).toLowerCase() === '.json'
    )
    if (jsonArtifact) {
      const raw = await fsp.readFile(jsonArtifact.absolutePath, 'utf8').catch(() => '')
      try {
        candidate = JSON.parse(raw)
      } catch {
        remediations.push({
          probe: 'json_schema',
          code: 'invalid_json',
          message: `Artifact "${jsonArtifact.name}" is not valid JSON.`
        })
      }
    } else {
      const fenced = /```json\s*([\s\S]*?)```/i.exec(input.replyBody)
      try {
        candidate = JSON.parse(fenced ? fenced[1]! : input.replyBody)
      } catch {
        remediations.push({
          probe: 'json_schema',
          code: 'invalid_json',
          message: 'Structured JSON payload could not be parsed from reply or artifact.'
        })
      }
    }
  }
  if (remediations.length === 0 && input.jsonSchema) {
    const parsed = input.jsonSchema.safeParse(candidate)
    if (!parsed.success) {
      remediations.push({
        probe: 'json_schema',
        code: 'schema_validation_failed',
        message: parsed.error.issues[0]?.message ?? 'JSON payload failed schema validation.'
      })
    }
  }
  return { probe: 'json_schema', passed: remediations.length === 0, remediations }
}

export async function runStatefulOpsReceiptProbe(
  input: RunComposableStep1ProbesInput
): Promise<SingleProbeOutcome> {
  const remediations: ProbeRemediationItem[] = []
  const receipt = input.statefulReceipt
  const data = receipt?.receiptData ?? null
  if (!data) {
    remediations.push({
      probe: 'stateful_ops_receipt',
      code: 'missing_receipt',
      message:
        'Stateful operation requires a structured receipt describing the target resource and outcome.'
    })
  } else {
    const required = receipt?.requiredFields ?? ['resourceKey', 'action', 'status']
    for (const field of required) {
      const value = data[field]
      if (value === undefined || value === null || String(value).trim().length === 0) {
        remediations.push({
          probe: 'stateful_ops_receipt',
          code: 'incomplete_receipt_field',
          message: `Stateful ops receipt is missing required field "${field}".`
        })
      }
    }
  }
  const evidencePaths = [
    ...(receipt?.evidenceArtifactPaths ?? []),
    ...(input.artifacts ?? []).map((a) => a.absolutePath)
  ]
  let hasNonEmptyEvidence = false
  for (const path of evidencePaths) {
    const stat = await fsp.stat(path).catch(() => null)
    if (stat && stat.isFile() && stat.size > 0) {
      hasNonEmptyEvidence = true
      break
    }
  }
  if (!hasNonEmptyEvidence) {
    remediations.push({
      probe: 'stateful_ops_receipt',
      code: 'missing_ops_evidence',
      message:
        'Stateful operation requires at least one non-empty screenshot or audit log artifact.'
    })
  }
  return { probe: 'stateful_ops_receipt', passed: remediations.length === 0, remediations }
}

export async function runGitWorktreeProbe(
  input: RunComposableStep1ProbesInput,
  runner: CommandRunnerFn
): Promise<SingleProbeOutcome> {
  const remediations: ProbeRemediationItem[] = []
  for (const filePath of input.worktreeCheck?.changedFilePaths ?? []) {
    const content = await fsp.readFile(filePath, 'utf8').catch(() => '')
    if (CONFLICT_MARKER_PATTERN.test(content)) {
      remediations.push({
        probe: 'git_worktree_clean_and_test',
        code: 'merge_conflict_marker',
        message: `Unresolved merge conflict markers detected in "${filePath}".`
      })
    }
  }
  if (input.worktreeCheck?.testCommand) {
    const { program, args, cwd } = input.worktreeCheck.testCommand
    const result = await runner(program, args, { cwd, timeoutMs: 120_000 })
    if (result.exitCode !== 0) {
      remediations.push({
        probe: 'git_worktree_clean_and_test',
        code: 'targeted_test_failed',
        message: `Targeted test command exited with code ${result.exitCode}: ${(result.stderr || result.stdout).trim().slice(0, 200)}`
      })
    }
  }
  return { probe: 'git_worktree_clean_and_test', passed: remediations.length === 0, remediations }
}

export async function runVaultSkillCheckScriptProbe(
  input: RunComposableStep1ProbesInput,
  runner: CommandRunnerFn
): Promise<SingleProbeOutcome> {
  const remediations: ProbeRemediationItem[] = []
  const spec = input.vaultSkillCheckScript
  if (!spec) {
    return { probe: 'vault_skill_check_script', passed: true, remediations }
  }
  const userDataPath = input.userDataPath ?? getProfileUserDataPath()
  const platform = input.platform ?? process.platform
  const scriptsRoot = resolve(join(userDataPath, 'control-plane', 'scripts'))
  const candidateReal = await fsp.realpath(spec.scriptPath).catch(() => null)
  const rootReal = await fsp.realpath(scriptsRoot).catch(() => scriptsRoot)
  if (!candidateReal || !isPathEqualOrUnder(candidateReal, rootReal, platform)) {
    remediations.push({
      probe: 'vault_skill_check_script',
      code: 'unapproved_check_script_path',
      message: 'Skill check script must live inside <userData>/control-plane/scripts/.'
    })
    return { probe: 'vault_skill_check_script', passed: false, remediations }
  }
  const program = spec.program ?? candidateReal
  const args = spec.program ? [candidateReal, ...(spec.args ?? [])] : [...(spec.args ?? [])]
  const res = await runner(program, args, { cwd: spec.cwd, timeoutMs: 60_000 })
  if (res.exitCode !== 0) {
    remediations.push({
      probe: 'vault_skill_check_script',
      code: 'skill_check_script_failed',
      message: `Vault skill check script failed with exit code ${res.exitCode}: ${(res.stderr || res.stdout).trim().slice(0, 200)}`
    })
  }
  return { probe: 'vault_skill_check_script', passed: remediations.length === 0, remediations }
}
