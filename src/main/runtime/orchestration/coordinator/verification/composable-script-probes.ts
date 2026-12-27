// Vault skill check script Step 1 probe with interpreter allowlist enforcement (SRC-15/m-03).
import * as fsp from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type {
  CommandRunnerFn,
  ProbeRemediationItem,
  RunComposableStep1ProbesInput,
  SingleProbeOutcome
} from './composable-probe-runners'

const ALLOWED_VAULT_SCRIPT_INTERPRETERS: ReadonlySet<string> = new Set([
  'pwsh',
  'powershell',
  'bash',
  'sh',
  'node',
  'bun',
  'python3'
])

function isAllowedCheckScriptInterpreter(program: string): boolean {
  const base = basename(program.trim())
    .toLowerCase()
    .replace(/\.exe$/, '')
  return ALLOWED_VAULT_SCRIPT_INTERPRETERS.has(base)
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
  if (spec.program && !isAllowedCheckScriptInterpreter(spec.program)) {
    remediations.push({
      probe: 'vault_skill_check_script',
      code: 'unapproved_check_script_interpreter',
      message: `Interpreter "${spec.program}" is not in the approved vault skill check interpreter allowlist.`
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
