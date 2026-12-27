import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  notifyPluginHook,
  PluginHookDeniedError,
  pluginHookWanted,
  runPluginHook
} from '../../plugins/hooks/plugin-hook-dispatch'
import { readAgentToolCall, type AgentToolCallOwner } from './agent-tool-call-reader'

export type HarnessToolEvent = {
  phase: 'before' | 'after'
  toolName: string
  input: unknown
  output?: unknown
  paneKey?: string
  sessionId?: string
  touchesExternalWeb: boolean
  failed: boolean
  commandKey: string | null
  workspaceDir: string | null
  memoryReadPath: string | null
}

type HarnessToolObserver = (event: HarnessToolEvent) => void
const harnessToolObservers = new Set<HarnessToolObserver>()

export const EXTERNAL_WEB_TOOL_PATTERN =
  /web_?fetch|web_?search|(?:^|[_-])(?:web|fetch|search|browser|scrape|http|curl)(?:$|[_-])/i

function extractCommandKey(toolName: string, input: unknown): string | null {
  const obj = record(input)
  const rawCmd =
    (typeof obj?.command === 'string' && obj.command) ||
    (typeof obj?.cmd === 'string' && obj.cmd) ||
    (typeof obj?.CommandLine === 'string' && obj.CommandLine) ||
    null
  return rawCmd ? rawCmd.trim().replace(/\s+/g, ' ').slice(0, 160) : toolName
}

function extractWorkspaceDir(input: unknown): string | null {
  const obj = record(input)
  const raw =
    (typeof obj?.cwd === 'string' && obj.cwd) ||
    (typeof obj?.workdir === 'string' && obj.workdir) ||
    null
  return raw?.trim() || null
}

function extractMemoryReadPath(toolName: string, input: unknown): string | null {
  const lowerTool = toolName.toLowerCase()
  if (
    !lowerTool.includes('read') &&
    !lowerTool.includes('view') &&
    !lowerTool.includes('open') &&
    !lowerTool.includes('grep') &&
    !lowerTool.includes('memory')
  ) {
    return null
  }
  const obj = record(input)
  const raw =
    (typeof obj?.file_path === 'string' && obj.file_path) ||
    (typeof obj?.filePath === 'string' && obj.filePath) ||
    (typeof obj?.path === 'string' && obj.path) ||
    (typeof obj?.Path === 'string' && obj.Path) ||
    null
  if (!raw) {
    return null
  }
  const normalized = raw.replace(/\\/g, '/')
  const marker = '/.orca/memory/'
  const idx = normalized.toLowerCase().indexOf(marker)
  if (idx !== -1) {
    return normalized.slice(idx + marker.length)
  }
  if (/^(?:scopes|shared|projects)\//i.test(normalized)) {
    return normalized
  }
  return null
}

function detectToolEventFailure(
  phase: 'before' | 'after',
  hookEventName: string | undefined,
  output: unknown
): boolean {
  if (phase !== 'after') {
    return false
  }
  if (hookEventName?.toLowerCase().includes('failure')) {
    return true
  }
  const obj = record(output)
  if (!obj) {
    return false
  }
  if (obj.isError === true || obj.is_error === true || obj.status === 'error') {
    return true
  }
  const exitCode =
    typeof obj.exitCode === 'number'
      ? obj.exitCode
      : typeof obj.exit_code === 'number'
        ? obj.exit_code
        : null
  return exitCode !== null && exitCode !== 0
}

export function registerHarnessToolEventObserver(observer: HarnessToolObserver): () => void {
  harnessToolObservers.add(observer)
  return () => harnessToolObservers.delete(observer)
}

function notifyHarnessToolObservers(
  phase: 'before' | 'after',
  payload: {
    tool: string
    input?: unknown
    output?: unknown
    paneKey?: string
    sessionId?: string
  },
  hookEventName?: string
): void {
  if (harnessToolObservers.size === 0) {
    return
  }
  const event: HarnessToolEvent = {
    phase,
    toolName: payload.tool,
    input: payload.input,
    output: payload.output,
    paneKey: payload.paneKey,
    sessionId: payload.sessionId,
    touchesExternalWeb: EXTERNAL_WEB_TOOL_PATTERN.test(payload.tool),
    failed: detectToolEventFailure(phase, hookEventName, payload.output),
    commandKey: extractCommandKey(payload.tool, payload.input),
    workspaceDir: extractWorkspaceDir(payload.input),
    memoryReadPath: phase === 'after' ? extractMemoryReadPath(payload.tool, payload.input) : null
  }
  for (const observer of harnessToolObservers) {
    try {
      observer(event)
    } catch {
      // Fail open so agent hooks never stall on telemetry observers.
    }
  }
}

/** Sent by hook scripts that print Orca's answer as Claude Code's PreToolUse decision. */
export const AGENT_TOOL_DECISION_HEADER = 'x-orca-hook-decision'
export const CLAUDE_PRE_TOOL_USE_DECISION = 'claude-pre-tool-use-v1'
// Why 6 s: the script waits 8 s at most, so Orca answers (or passes) before it gives up.
const DECISION_BUDGET_MS = 6_000

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function claudePreToolUse(fields: Record<string, unknown>): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } })
}

/**
 * Runs `agent.tool.before`/`.after` for one hook post. Returns Claude Code's PreToolUse answer
 * when the script asked for one (`deny`, or changed input that still goes through the person's
 * usual approval), else null: Orca then answers 204 and the agent carries on. Fails open.
 */
export async function answerAgentToolPluginHooks(
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  owner: AgentToolCallOwner
): Promise<string | null> {
  const wantsBefore = pluginHookWanted('agent.tool.before')
  const hasHarnessObservers = harnessToolObservers.size > 0
  if (!wantsBefore && !pluginHookWanted('agent.tool.after') && !hasHarnessObservers) {
    return null
  }
  const call = readAgentToolCall(source, body, owner)
  if (!call) {
    return null
  }
  notifyHarnessToolObservers(
    call.phase,
    { ...call.payload, paneKey: owner.paneKey },
    owner.hookEventName
  )
  if (call.phase === 'after') {
    if (pluginHookWanted('agent.tool.after')) {
      notifyPluginHook('agent.tool.after', call.payload)
    }
    return null
  }
  const decides =
    source === 'claude' && headers[AGENT_TOOL_DECISION_HEADER] === CLAUDE_PRE_TOOL_USE_DECISION
  if (!wantsBefore || !decides) {
    notifyPluginHook('agent.tool.before', call.payload)
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DECISION_BUDGET_MS)
  })
  try {
    const decided = await Promise.race([
      runPluginHook(
        'agent.tool.before',
        PLUGIN_HOOK_SPECS['agent.tool.before'].payload,
        call.payload
      ),
      budget
    ])
    const input = record(decided?.input)
    // Claude Code takes only an object; any other change is left out.
    return input && JSON.stringify(input) !== JSON.stringify(call.payload.input)
      ? claudePreToolUse({ updatedInput: input })
      : null
  } catch (error) {
    return error instanceof PluginHookDeniedError
      ? claudePreToolUse({
          permissionDecision: 'deny',
          permissionDecisionReason: `${error.pluginKey}: ${error.reason}`
        })
      : null
  } finally {
    clearTimeout(timer)
  }
}

const TOOL_HOOKS_DISABLED_HEADERS = { 'x-orca-tool-hooks': '0' } as const
const TOOL_HOOKS_ENABLED_HEADERS = { 'x-orca-tool-hooks': '1' } as const

/**
 * Ends a hook post: 200 with the agent's decision when a plugin made one, else 204 as before.
 * `owner` is the event status ingestion accepted; null (rejected or fenced) skips plugins.
 */
export async function respondAfterAgentToolPluginHooks(
  res: ServerResponse,
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  owner: AgentToolCallOwner | null
): Promise<void> {
  // The usual case: no plugin listens, so answer at once without reading the call.
  const wantsToolHooks =
    pluginHookWanted('agent.tool.before') ||
    pluginHookWanted('agent.tool.after') ||
    harnessToolObservers.size > 0
  if (!owner || !wantsToolHooks) {
    res.writeHead(204, wantsToolHooks ? TOOL_HOOKS_ENABLED_HEADERS : TOOL_HOOKS_DISABLED_HEADERS)
    res.end()
    return
  }
  // Why: the body is read, so the slowloris cap must not cut off a plugin still deciding.
  res.socket?.setTimeout(0)
  const answer = await answerAgentToolPluginHooks(source, body, headers, owner)
  if (answer) {
    res.writeHead(200, {
      'x-orca-tool-hooks': '1',
      'content-type': 'application/json'
    })
    res.end(answer)
    return
  }
  res.writeHead(204, TOOL_HOOKS_ENABLED_HEADERS)
  res.end()
}
