// Shell-free authorized CLI execution (`execFile(shell: false)`) with external-content tainting (SRC-14).
import { execFile as nodeExecFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { isValidCliCommandName } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { BotCapabilityBundleStore } from '../../bot-capabilities/bot-capability-bundle-store'
import { readCliRegistry } from '../../cli-tools/cli-registry-store'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import { runLifecycleWriteTransaction } from '../../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'

const DEFAULT_CLI_TIMEOUT_MS = 30_000
const DEFAULT_CLI_MAX_BUFFER = 2 * 1024 * 1024

export type ExecFileNoShellResult = {
  stdout: string
  stderr: string
  exitCode: number
}

export type ExecFileNoShellRunner = (
  resolvedPath: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; maxBuffer: number }
) => Promise<ExecFileNoShellResult>

function defaultExecFileNoShell(
  resolvedPath: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; maxBuffer: number }
): Promise<ExecFileNoShellResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    nodeExecFile(
      resolvedPath,
      [...args],
      {
        shell: false,
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolvePromise({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            exitCode: 0
          })
          return
        }
        const rawCode = 'code' in error ? Reflect.get(error, 'code') : undefined
        const exitCode = typeof rawCode === 'number' ? rawCode : 1
        if (typeof rawCode === 'string' && !stdout && !stderr) {
          rejectPromise(error)
          return
        }
        resolvePromise({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? error.message),
          exitCode
        })
      }
    )
  })
}

export function markLeaseTaintedExternal(
  db: OrchestrationDb,
  lookup: { askId?: string | null; dispatchId?: string | null; orcaSessionId?: string | null },
  now = Date.now()
): number {
  const askId = lookup.askId?.trim() || null
  const dispatchId = lookup.dispatchId?.trim() || null
  const orcaSessionId = lookup.orcaSessionId?.trim() || null
  if (!askId && !dispatchId && !orcaSessionId) {
    return 0
  }
  return runLifecycleWriteTransaction(db.db, 'mark_lease_tainted_external', () => {
    const res = db.db
      .prepare(
        `UPDATE cross_bot_watchdog_leases
         SET tainted_external = 1, updated_at = ?
         WHERE (? IS NOT NULL AND ask_id = ?)
            OR (? IS NOT NULL AND dispatch_id = ?)
            OR (? IS NOT NULL AND orca_session_id = ?)`
      )
      .run(now, askId, askId, dispatchId, dispatchId, orcaSessionId, orcaSessionId)
    return Number(res.changes)
  })
}

const SHELL_METACHAR_ARG_PATTERN = /(?:&&|\|\||[;|`\r\n]|\$\(|%[A-Za-z_][A-Za-z0-9_]*%)/

export function hasSuspiciousShellInjectionArg(args: readonly string[]): boolean {
  return args.some((arg) => arg.includes('\0') || SHELL_METACHAR_ARG_PATTERN.test(arg))
}

export type ExecAuthorizedCliNoShellInput = {
  db: OrchestrationDb
  botId: string
  command: string
  args: readonly string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  userDataPath?: string
  askId?: string | null
  dispatchId?: string | null
  orcaSessionId?: string | null
  rejectShellMetacharArgs?: boolean
  resolveCommand?: (command: string, env: NodeJS.ProcessEnv) => Promise<string | null>
  execFileRunner?: ExecFileNoShellRunner
  now?: number
}

export type ExecAuthorizedCliNoShellOutput = ExecFileNoShellResult & {
  command: string
  resolvedPath: string
  taintedExternal: boolean
}

/**
 * Resolves a registered binary from cli-registry-store, verifies authorization in SQLite
 * bot_capability_bundles, executes via `execFile(resolvedPath, args, { shell: false })`,
 * and atomically sets `tainted_external = 1` when `touchesExternalContent === true`.
 */
export async function execAuthorizedCliNoShell(
  input: ExecAuthorizedCliNoShellInput
): Promise<ExecAuthorizedCliNoShellOutput> {
  const command = input.command.trim()
  if (!isValidCliCommandName(command)) {
    throw new OrchestrationError(
      'cli_not_authorized',
      `Invalid CLI command name: "${input.command}".`
    )
  }
  for (const arg of input.args) {
    if (arg.includes('\0')) {
      throw new OrchestrationError(
        'cli_not_authorized',
        'CLI arguments must not contain null bytes.'
      )
    }
  }
  if (input.rejectShellMetacharArgs && hasSuspiciousShellInjectionArg(input.args)) {
    throw new OrchestrationError(
      'cli_not_authorized',
      `CLI invocation rejected due to shell metacharacter injection attempt in "${command}".`
    )
  }

  const bundle = new BotCapabilityBundleStore(input.db, {
    userDataPath: input.userDataPath
  }).getActiveBundle(input.botId)
  if (!bundle) {
    throw new OrchestrationError(
      'cli_not_authorized',
      `Bot "${input.botId}" has no active approved capability bundle.`
    )
  }
  if (bundle.toolkit.cliMode === 'none') {
    throw new OrchestrationError(
      'cli_not_authorized',
      `Bot "${input.botId}" runs in cliMode="none" and cannot execute CLI commands.`
    )
  }
  if (!bundle.toolkit.authorizedCliCommands.includes(command)) {
    throw new OrchestrationError(
      'cli_not_authorized',
      `CLI command "${command}" is not authorized in bot "${input.botId}" capability bundle.`
    )
  }

  const registry = await readCliRegistry(input.userDataPath)
  const entry = registry.entries.find((candidate) => candidate.command === command)
  if (!entry) {
    throw new OrchestrationError(
      'cli_not_authorized',
      `CLI command "${command}" is not registered in cli-registry-store.`
    )
  }

  const env = input.env ?? process.env
  const resolver = input.resolveCommand ?? ((cmd, e) => resolveCommandOnLocalPath(cmd, { env: e }))
  const resolvedPath = await resolver(command, env)
  if (!resolvedPath || !isAbsolute(resolvedPath)) {
    throw new OrchestrationError(
      'cli_not_authorized',
      `CLI command "${command}" could not be resolved to an absolute host binary path.`
    )
  }

  const touchesExternalContent = entry.touchesExternalContent === true
  if (touchesExternalContent) {
    markLeaseTaintedExternal(
      input.db,
      {
        askId: input.askId,
        dispatchId: input.dispatchId,
        orcaSessionId: input.orcaSessionId
      },
      input.now
    )
  }

  const runner = input.execFileRunner ?? defaultExecFileNoShell
  const result = await runner(resolvedPath, input.args, {
    cwd: input.cwd,
    env,
    timeoutMs: input.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
    maxBuffer: DEFAULT_CLI_MAX_BUFFER
  })

  return {
    ...result,
    command,
    resolvedPath,
    taintedExternal: touchesExternalContent
  }
}
