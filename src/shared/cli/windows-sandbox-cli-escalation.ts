/** Codex's Windows sandbox account cannot read Orca's install (#49301) or its runtime metadata (#56562),
 *  so its shell cannot run the CLI or reach Orca. `laterCommand` names the command the agent most needs
 *  to keep working, such as worker_done. */
export function windowsSandboxCliEscalationRule(cli: string, laterCommand: string): string {
  return `On Windows, if a sandboxed shell reports \`${cli}\` as not recognized or access denied before Orca itself runs, or \`${cli}\` reports permission denied reading Orca runtime metadata or connecting to Orca, the sandbox cannot reach Orca: re-run that command, and later \`${cli}\` commands including ${laterCommand}, with escalated permissions.`
}

/** Guidance injected in place of Windows shell escalation when a bot's cliMode is 'none'. */
export function orcaHarnessMcpNoShellGuidance(): string {
  return 'Shell/CLI execution is disabled for this session (`cliMode: none`). Use the managed `orca-harness-mcp` tools (`orca_orchestration_reply`, `orca_orchestration_handback`, `orca_orchestration_status`, `orca_memory_note`) instead of invoking shell commands.'
}
