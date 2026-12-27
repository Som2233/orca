// Built-in `orca-harness-mcp` loopback MCP endpoint mounted inside BotToolRelay (SRC-14).
import type { IncomingMessage, ServerResponse } from 'node:http'
import { errorMessage } from '#shared/errors/error-message'
import { BotCapabilityBundleStore } from '../../bot-capabilities/bot-capability-bundle-store'
import { writeThreeDomainMemoryNote } from '../../memory/three-domain-memory-note-writer'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import {
  enforceMandateGateway,
  type MandateGatewayMode
} from '../../runtime/rpc/dispatch/mandate-gateway-guard'
import { execAuthorizedCliNoShell, type ExecFileNoShellRunner } from './authorized-cli-executor'
import { readBody } from './bot-tool-relay-requests'
import {
  HARNESS_MCP_CORE_TOOLS,
  HARNESS_MCP_OPTIONAL_BROWSER_TOOLS,
  type HarnessMcpToolDescriptor
} from './orca-harness-mcp-tools'

export type { HarnessMcpToolDescriptor } from './orca-harness-mcp-tools'

export type HarnessMcpToolContext = {
  botId: string
  callerToken: string | null
  askId: string | null
  dispatchId: string | null
  orcaSessionId: string | null
}

export type OrcaHarnessMcpDeps = {
  db: OrchestrationDb
  userDataPath?: string
  memoryRoot?: string
  enableBrowserTools?: boolean
  /** Require a valid host-issued session caller token on every tool call (default: true). */
  requireCallerToken?: boolean
  resolveCommand?: (command: string, env: NodeJS.ProcessEnv) => Promise<string | null>
  execFileRunner?: ExecFileNoShellRunner
  env?: NodeJS.ProcessEnv
  onOrchestrationReply?: (
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ) => Promise<unknown>
  onOrchestrationHandback?: (
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ) => Promise<unknown>
  onOrchestrationStatus?: (
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ) => Promise<unknown>
  onMemoryShow?: (args: Record<string, unknown>, ctx: HarnessMcpToolContext) => Promise<unknown>
  onMemorySearch?: (args: Record<string, unknown>, ctx: HarnessMcpToolContext) => Promise<unknown>
  onMemoryNote?: (args: Record<string, unknown>, ctx: HarnessMcpToolContext) => Promise<unknown>
  onMemoryStatus?: (args: Record<string, unknown>, ctx: HarnessMcpToolContext) => Promise<unknown>
  onBrowserTool?: (
    toolName: string,
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ) => Promise<unknown>
  onAuditViolation?: (violation: {
    code: string
    message: string
    method: string
    mode?: MandateGatewayMode
  }) => void
}

export type OrcaHarnessMcpEndpoint = {
  listTools: (botId?: string) => HarnessMcpToolDescriptor[]
  callTool: (
    name: string,
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ) => Promise<unknown>
  handleHttp: (req: IncomingMessage, res: ServerResponse, botId: string) => Promise<void>
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  return Object.fromEntries(Object.entries(value))
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new OrchestrationError('invalid_argument', 'CLI args must be an array of strings.')
  }
  return value
}

function parseNoteKind(
  value: unknown
): 'convention' | 'pitfall' | 'decision' | 'preference' | 'workflow-candidate' {
  switch (value) {
    case 'convention':
    case 'pitfall':
    case 'decision':
    case 'preference':
    case 'workflow-candidate':
      return value
    default:
      return 'convention'
  }
}

/** Creates the built-in `orca-harness-mcp` JSON-RPC handler for BotToolRelay (`127.0.0.1`). */
export function createOrcaHarnessMcpEndpoint(deps: OrcaHarnessMcpDeps): OrcaHarnessMcpEndpoint {
  const browserAllowedForBot = (botId?: string): boolean => {
    if (botId) {
      const bundle = new BotCapabilityBundleStore(deps.db, {
        userDataPath: deps.userDataPath
      }).getActiveBundle(botId)
      if (bundle) {
        return (bundle.mountsAndLocks.orcaBrowserProfiles?.length ?? 0) > 0
      }
    }
    return deps.enableBrowserTools === true
  }

  const listTools = (botId?: string): HarnessMcpToolDescriptor[] =>
    browserAllowedForBot(botId)
      ? [...HARNESS_MCP_CORE_TOOLS, ...HARNESS_MCP_OPTIONAL_BROWSER_TOOLS]
      : [...HARNESS_MCP_CORE_TOOLS]

  const callTool = async (
    name: string,
    args: Record<string, unknown>,
    ctx: HarnessMcpToolContext
  ): Promise<unknown> => {
    const rpcMethod = name.replace(/^orca_/, '').replace(/_/g, '.')
    enforceMandateGateway({
      db: deps.db,
      method: rpcMethod,
      params: args,
      botId: ctx.botId,
      targetResourceKey: asString(args.resourceKey),
      currentOrigin: asString(args.url),
      m3GrantToken: asString(args.m3GrantToken),
      callerFencing: {
        callerToken: ctx.callerToken,
        askId: ctx.askId,
        requireCallerToken: deps.requireCallerToken !== false
      },
      env: deps.env,
      onAuditViolation: deps.onAuditViolation
    })

    switch (name) {
      case 'orca_orchestration_reply':
        return deps.onOrchestrationReply
          ? deps.onOrchestrationReply(args, ctx)
          : { ok: true, id: args.id }
      case 'orca_orchestration_handback':
        return deps.onOrchestrationHandback
          ? deps.onOrchestrationHandback(args, ctx)
          : { ok: true, id: args.id, reason: args.reason }
      case 'orca_orchestration_status':
        return deps.onOrchestrationStatus
          ? deps.onOrchestrationStatus(args, ctx)
          : { ok: true, recorded: true }
      case 'orca_memory_show':
        return deps.onMemoryShow ? deps.onMemoryShow(args, ctx) : { ok: true }
      case 'orca_memory_search':
        return deps.onMemorySearch ? deps.onMemorySearch(args, ctx) : { hits: [] }
      case 'orca_memory_note':
        if (deps.onMemoryNote) {
          return deps.onMemoryNote(args, ctx)
        }
        return writeThreeDomainMemoryNote(
          {
            scope: asString(args.scope) ?? 'shared',
            kind: parseNoteKind(args.kind),
            body: asString(args.body) ?? '',
            actor: ctx.botId,
            callerSessionId: ctx.orcaSessionId ?? undefined,
            dispatchId: ctx.dispatchId ?? undefined,
            askId: ctx.askId ?? undefined
          },
          { db: deps.db, callerSessionId: ctx.orcaSessionId, memoryRoot: deps.memoryRoot }
        )
      case 'orca_memory_status':
        return deps.onMemoryStatus ? deps.onMemoryStatus(args, ctx) : { ok: true }
      case 'orca_authorized_cli_exec': {
        const command = asString(args.command)
        if (!command) {
          throw new OrchestrationError('cli_not_authorized', 'CLI command is required.')
        }
        return execAuthorizedCliNoShell({
          db: deps.db,
          botId: ctx.botId,
          command,
          args: asStringArray(args.args ?? []),
          cwd: asString(args.cwd) ?? undefined,
          userDataPath: deps.userDataPath,
          askId: ctx.askId,
          dispatchId: ctx.dispatchId,
          orcaSessionId: ctx.orcaSessionId,
          rejectShellMetacharArgs: true,
          resolveCommand: deps.resolveCommand,
          execFileRunner: deps.execFileRunner,
          env: deps.env
        })
      }
      default: {
        if (name.startsWith('orca_browser_')) {
          if (!browserAllowedForBot(ctx.botId) || !deps.onBrowserTool) {
            throw new OrchestrationError(
              'mandate_denied',
              `Optional browser tool "${name}" is not enabled for bot "${ctx.botId}".`
            )
          }
          return deps.onBrowserTool(name, args, ctx)
        }
        throw new OrchestrationError('invalid_argument', `Unknown orca-harness-mcp tool: ${name}`)
      }
    }
  }

  const handleHttp = async (
    req: IncomingMessage,
    res: ServerResponse,
    botId: string
  ): Promise<void> => {
    const raw = await readBody(req)
    let id: unknown = null
    try {
      const rpc = toRecord(JSON.parse(raw.toString('utf8')))
      id = rpc.id ?? null
      const method = asString(rpc.method) ?? ''
      if (method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              serverInfo: { name: 'orca-harness-mcp', version: '1.0.0' },
              capabilities: { tools: {} }
            }
          })
        )
        return
      }
      if (method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: listTools(botId) } }))
        return
      }
      if (method === 'tools/call') {
        const rpcParams = toRecord(rpc.params)
        const toolName = asString(rpcParams.name) ?? ''
        const toolArgs = toRecord(rpcParams.arguments)
        const ctx: HarnessMcpToolContext = {
          botId,
          callerToken: asString(req.headers['x-orca-session-caller-token']),
          askId: asString(req.headers['x-orca-ask-id']),
          dispatchId: asString(req.headers['x-orca-dispatch-id']),
          orcaSessionId: asString(req.headers['x-orca-session-id'])
        }
        const output = await callTool(toolName, toolArgs, ctx)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(output) }],
              structuredContent: output
            }
          })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unsupported MCP method: ${method}` }
        })
      )
    } catch (error) {
      const code = error instanceof OrchestrationError ? error.code : 'internal_error'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: errorMessage(error), data: { errorCode: code } }
        })
      )
    }
  }

  return { listTools, callTool, handleHttp }
}
