import type {
  BotCapabilityBundle,
  CliExecutionMode
} from '#shared/bot-capabilities/bot-capabilities-types'
import { isBotPrimary, normalizePrimaryBotId } from '#shared/bots/bot-primary'
import { orcaHarnessMcpNoShellGuidance } from '#shared/cli/windows-sandbox-cli-escalation'

export type BotPreambleHarnessOptions = {
  /** True for the designated primary-router bot, false for a non-primary worker, undefined for legacy callers. */
  isPrimary?: boolean
  /** Active BotCapabilityBundle CLI execution mode; 'none' replaces Windows shell escalation with MCP guidance. */
  cliMode?: CliExecutionMode
}

export function resolveBotPreambleHarnessOptions(input: {
  botId: string
  primaryBotId?: string | null
  activeBundle?: BotCapabilityBundle | null
}): BotPreambleHarnessOptions | undefined {
  const hasPrimary = normalizePrimaryBotId(input.primaryBotId) !== null
  const isPrimary = hasPrimary ? isBotPrimary(input.primaryBotId, { id: input.botId }) : undefined
  const cliMode = input.activeBundle?.toolkit.cliMode
  if (isPrimary === undefined && cliMode === undefined) {
    return undefined
  }
  return {
    ...(isPrimary !== undefined ? { isPrimary } : {}),
    ...(cliMode !== undefined ? { cliMode } : {})
  }
}

const PRIMARY_OUTBOX_GUIDANCE =
  '- Host-owned Outbox: submit outbound external notifications through Orca host OutboxSendIntent (never invoke external connector write tools directly).'

const WORKER_DEPTH1_GUIDANCE =
  '- Depth-1 worker boundary: do not delegate to other bots via `orca orchestration send --to bot:...`; report results with `orca orchestration reply` or return misrouted/out-of-scope/auth-challenge tasks via `orca orchestration handback`.'

/**
 * Applies role-aware and CLI-mode trimming to a rendered bot preamble rules block without
 * mutating the shared cache entries used by legacy callers.
 */
export function applyBotPreambleHarnessTrimming(
  block: string,
  options?: BotPreambleHarnessOptions
): string {
  if (!options || (options.isPrimary === undefined && options.cliMode === undefined)) {
    return block
  }
  const lines = block.split('\n')
  const filtered: string[] = []
  let insertedMcpGuidance = false

  for (const line of lines) {
    if (options.cliMode === 'none' && line.includes('On Windows, if a sandboxed shell reports')) {
      filtered.push(`- ${orcaHarnessMcpNoShellGuidance()}`)
      insertedMcpGuidance = true
      continue
    }
    if (
      options.isPrimary === true &&
      (line.startsWith('- Everything else is work, done as your owner with the service') ||
        line.startsWith('- Slack is always you, the bot: `orca slack`') ||
        line.startsWith('- `slack` — DMs (`slack post @person`)'))
    ) {
      continue
    }
    if (
      options.isPrimary === false &&
      (line.startsWith('**Delegate code work to workers:**') ||
        line.startsWith('- Cross-bot: check `orca bot list`'))
    ) {
      continue
    }
    filtered.push(line)
  }

  const additions: string[] = []
  if (options.cliMode === 'none' && !insertedMcpGuidance) {
    additions.push(`- ${orcaHarnessMcpNoShellGuidance()}`)
  }
  if (options.isPrimary === true) {
    additions.push(PRIMARY_OUTBOX_GUIDANCE)
  }
  if (options.isPrimary === false) {
    additions.push(WORKER_DEPTH1_GUIDANCE)
  }
  return additions.length > 0
    ? `${filtered.join('\n')}\n\n${additions.join('\n')}`
    : filtered.join('\n')
}
