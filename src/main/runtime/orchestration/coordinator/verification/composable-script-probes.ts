// Vault skill check script Step 1 probe with interpreter allowlist enforcement (SRC-15/m-03).
import * as fsp from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { isPathEqualOrUnder } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import type { BotCapabilityBundle } from '#shared/bot-capabilities/bot-capabilities-types'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { OrchestrationDb } from '../../db/orchestration-db'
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

function defaultInvocationForScript(
  scriptPath: string,
  platform: NodeJS.Platform
): { program: string; prefixArgs: string[] } {
  const ext = extname(scriptPath).toLowerCase()
  if (ext === '.ps1') {
    return {
      program: platform === 'win32' ? 'powershell.exe' : 'pwsh',
      prefixArgs: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
    }
  }
  if (ext === '.sh') {
    return { program: 'bash', prefixArgs: [] }
  }
  if (ext === '.py') {
    return { program: 'python3', prefixArgs: [] }
  }
  if (ext === '.mjs' || ext === '.js') {
    return { program: 'node', prefixArgs: [] }
  }
  return { program: scriptPath, prefixArgs: [] }
}

function isPowerShellInterpreter(program: string): boolean {
  const base = basename(program.trim())
    .toLowerCase()
    .replace(/\.exe$/, '')
  return base === 'powershell' || base === 'pwsh'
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
  const resolved = spec.program
    ? {
        program: spec.program,
        prefixArgs:
          isPowerShellInterpreter(spec.program) && !(spec.args ?? []).includes('-File')
            ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
            : []
      }
    : defaultInvocationForScript(candidateReal, platform)
  const program = resolved.program
  const extraArgs = [...(spec.args ?? [])]
  const args =
    program === candidateReal
      ? extraArgs
      : extraArgs.includes('-File')
        ? [...extraArgs, candidateReal]
        : [...resolved.prefixArgs, candidateReal, ...extraArgs]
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

function scriptInvocationForExt(
  ext: string,
  platform: NodeJS.Platform
): { program?: string; args?: string[] } {
  if (ext === '.ps1') {
    return {
      program: platform === 'win32' ? 'powershell.exe' : 'pwsh',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
    }
  }
  if (ext === '.mjs' || ext === '.js') {
    return { program: 'node' }
  }
  if (ext === '.sh') {
    return { program: 'bash' }
  }
  if (ext === '.py') {
    return { program: 'python3' }
  }
  return {}
}

function parseSlugFromCheckFileName(fileName: string): string | undefined {
  const match = /^check\.([^.]+)\.[^.]+$/i.exec(fileName)
  return match?.[1]
}

export async function resolveApprovedVaultCheckScript(options: {
  userDataPath: string
  targetBot: string
  bundle?: Pick<BotCapabilityBundle, 'toolkit'> | null
  db?: OrchestrationDb | null
  memoryRoot?: string
  botHome?: string
  platform?: NodeJS.Platform
}): Promise<RunComposableStep1ProbesInput['vaultSkillCheckScript']> {
  const scriptsDir = join(options.userDataPath, 'control-plane', 'scripts')
  const entries = await fsp.readdir(scriptsDir).catch(() => [])
  const mountedSlugs = options.bundle?.toolkit.vaultSkillIds ?? []
  let matchedFile: string | undefined
  let matchedSlug: string | undefined

  for (const slug of mountedSlugs) {
    const prefix = `check.${slug}.`
    const found = entries.find((name) => name.startsWith(prefix))
    if (found) {
      matchedFile = found
      matchedSlug = slug
      break
    }
  }
  if (!matchedFile) {
    const exactPrefix = `check.${options.targetBot}.`
    matchedFile =
      entries.find((name) => name.startsWith(exactPrefix)) ??
      entries.find((name) => name.startsWith('check.'))
    matchedSlug = matchedFile ? parseSlugFromCheckFileName(matchedFile) : undefined
  }
  if (!matchedFile) {
    return undefined
  }
  const ext = extname(matchedFile).toLowerCase()
  const invocation = scriptInvocationForExt(ext, options.platform ?? process.platform)
  return {
    scriptPath: join(scriptsDir, matchedFile),
    ...invocation,
    ...(matchedSlug ? { skillSlug: matchedSlug } : {}),
    botId: options.targetBot,
    ...(options.botHome ? { botHome: options.botHome } : {}),
    ...(options.memoryRoot ? { memoryRoot: options.memoryRoot } : {}),
    ...(options.db ? { db: options.db } : {})
  }
}

const WIKI_CITATION_PATTERN = /\[\[((?:scopes|shared|wiki|projects)\/[^\]\r\n]+?)\]\]/gi

/** Extracts normalized memory paths cited in a reply body (`[[wiki/...]]` / `[[shared/...]]`) plus observed tool reads. */
export function extractReferencedMemoryPaths(
  replyBody: string,
  scopeKey: string,
  observedPaths: readonly string[] = []
): string[] {
  const refs = new Set<string>()
  for (const observed of observedPaths) {
    const cleaned = observed.replace(/\\/g, '/').trim()
    if (cleaned) {
      refs.add(cleaned)
    }
  }
  for (const match of replyBody.matchAll(WIKI_CITATION_PATTERN)) {
    const raw = match[1]?.trim().replace(/\\/g, '/')
    if (!raw) {
      continue
    }
    const normalized = raw.startsWith('wiki/') ? `scopes/${scopeKey}/${raw}` : raw
    refs.add(normalized.endsWith('.md') ? normalized : `${normalized}.md`)
  }
  return [...refs]
}
