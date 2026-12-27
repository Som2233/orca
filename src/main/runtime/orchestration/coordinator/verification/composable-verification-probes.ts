// Composable zero-token 6-probe verification resolver and orchestrator (SRC-15).
import { execFile as nodeExecFile } from 'node:child_process'
import { errorMessage } from '#shared/errors/error-message'
import type {
  BotCapabilityBundle,
  ComposableProbeKind
} from '#shared/bot-capabilities/bot-capabilities-types'
import { recordWorkflowSkillProbeOutcome } from '../../../../memory/workflow-skill-exporter'
import {
  runArtifactNonEmptyCleanProbe,
  runGitWorktreeProbe,
  runJsonSchemaProbe,
  runNoSecretLeakProbe,
  runStatefulOpsReceiptProbe,
  runVaultSkillCheckScriptProbe,
  type CommandRunnerFn,
  type ProbeRemediationItem,
  type RunComposableStep1ProbesInput,
  type SingleProbeOutcome
} from './composable-probe-runners'

export type {
  CommandRunnerFn,
  ProbeRemediationItem,
  RunComposableStep1ProbesInput,
  SingleProbeOutcome,
  StagedArtifactForProbe
} from './composable-probe-runners'

export type ProbeResolutionInput = {
  bundle?: Pick<BotCapabilityBundle, 'policyAndProbes' | 'mountsAndLocks'> | null
  writablePaths?: readonly string[]
  worktreeRepos?: readonly string[]
  exclusiveResources?: readonly string[]
  hasDocumentArtifacts?: boolean
  hasJsonSchema?: boolean
  hasStateMutation?: boolean
  matchedSkillCheckScript?: string | null
}

/** Dynamically stacks active Step 1 probes based on bundle policy, mounted resources, and matched skills. */
export function resolveActiveProbesForDispatch(input: ProbeResolutionInput): ComposableProbeKind[] {
  const active = new Set<ComposableProbeKind>(['no_secret_leak'])
  for (const probe of input.bundle?.policyAndProbes.verificationProbes ?? []) {
    active.add(probe)
  }
  const writableCount =
    (input.writablePaths?.length ?? 0) + (input.bundle?.mountsAndLocks.writablePaths.length ?? 0)
  if (writableCount > 0 || input.hasDocumentArtifacts) {
    active.add('artifact_non_empty_clean')
  }
  if (input.hasJsonSchema) {
    active.add('json_schema')
  }
  const exclusiveCount =
    (input.exclusiveResources?.length ?? 0) +
    (input.bundle?.mountsAndLocks.exclusiveResources.length ?? 0)
  if (exclusiveCount > 0 && input.hasStateMutation !== false) {
    active.add('stateful_ops_receipt')
  }
  const worktreeCount =
    (input.worktreeRepos?.length ?? 0) + (input.bundle?.mountsAndLocks.worktreeRepos.length ?? 0)
  if (worktreeCount > 0) {
    active.add('git_worktree_clean_and_test')
  }
  if (input.matchedSkillCheckScript) {
    active.add('vault_skill_check_script')
  }
  return [...active]
}

export type ComposableStep1ProbesResult = {
  passed: boolean
  activeProbes: ComposableProbeKind[]
  probeResults: SingleProbeOutcome[]
  remediations: ProbeRemediationItem[]
}

function defaultCommandRunner(
  program: string,
  args: readonly string[],
  options: { cwd?: string; timeoutMs: number }
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    try {
      nodeExecFile(
        program,
        [...args],
        { shell: false, cwd: options.cwd, timeout: options.timeoutMs, windowsHide: true },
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
    } catch (error) {
      resolvePromise({ exitCode: 1, stdout: '', stderr: errorMessage(error) })
    }
  })
}

/** Runs the active Step 1 composable zero-token probes and collects structured remediation items. */
export async function runComposableStep1Probes(
  input: RunComposableStep1ProbesInput
): Promise<ComposableStep1ProbesResult> {
  const runner: CommandRunnerFn = input.commandRunner ?? defaultCommandRunner
  const uniqueProbes = [...new Set(input.probes)]
  const probeResults: SingleProbeOutcome[] = []

  for (const probe of uniqueProbes) {
    switch (probe) {
      case 'no_secret_leak':
        probeResults.push(await runNoSecretLeakProbe(input))
        break
      case 'artifact_non_empty_clean':
        probeResults.push(await runArtifactNonEmptyCleanProbe(input))
        break
      case 'json_schema':
        probeResults.push(await runJsonSchemaProbe(input))
        break
      case 'stateful_ops_receipt':
        probeResults.push(await runStatefulOpsReceiptProbe(input))
        break
      case 'git_worktree_clean_and_test':
        probeResults.push(await runGitWorktreeProbe(input, runner))
        break
      case 'vault_skill_check_script': {
        const outcome = await runVaultSkillCheckScriptProbe(input, runner)
        probeResults.push(outcome)
        const cfg = input.vaultSkillCheckScript
        if (cfg?.skillSlug) {
          await recordWorkflowSkillProbeOutcome({
            slug: cfg.skillSlug,
            passed: outcome.passed,
            memoryRoot: cfg.memoryRoot,
            botId: cfg.botId,
            botHome: cfg.botHome,
            db: cfg.db,
            userDataPath: input.userDataPath
          }).catch(() => undefined)
        }
        break
      }
    }
  }

  const remediations = probeResults.flatMap((result) => result.remediations)
  return {
    passed: remediations.length === 0,
    activeProbes: uniqueProbes,
    probeResults,
    remediations
  }
}
