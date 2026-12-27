// Side-table binding a BotToolRelay instance to an optional loopback `orca-harness-mcp` endpoint.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { MCP_HOST_LIST_RELAY_OWNER, type RelayGrant } from './bot-tool-relay-grants'
import { RelayRefusal } from './bot-tool-relay-requests'
import type { OrcaHarnessMcpEndpoint } from './orca-harness-mcp'

const harnessMcpByRelay = new WeakMap<object, OrcaHarnessMcpEndpoint>()

/** Mounts or clears the built-in loopback `orca-harness-mcp` endpoint on a BotToolRelay instance. */
export function setRelayHarnessMcpEndpoint(
  relay: object,
  endpoint: OrcaHarnessMcpEndpoint | null
): void {
  if (endpoint) {
    harnessMcpByRelay.set(relay, endpoint)
  } else {
    harnessMcpByRelay.delete(relay)
  }
}

export async function dispatchRelayHarnessMcp(
  relay: object,
  req: IncomingMessage,
  res: ServerResponse,
  grant: RelayGrant
): Promise<void> {
  const endpoint = harnessMcpByRelay.get(relay)
  if (!endpoint || grant.owner === MCP_HOST_LIST_RELAY_OWNER) {
    throw new RelayRefusal(404, 'Harness MCP endpoint is unavailable for this token.')
  }
  await endpoint.handleHttp(req, res, grant.owner)
}

export function writeRelayFailure(
  res: ServerResponse,
  signal: AbortSignal | undefined,
  error: unknown,
  label: string,
  symbols: { agentLeft: symbol; credentialEnded: symbol; sessionEnded: string }
): void {
  const reason: unknown = signal?.aborted ? signal.reason : null
  if (reason === symbols.agentLeft || res.headersSent) {
    res.destroy()
    return
  }
  const refusal =
    reason === symbols.credentialEnded
      ? new RelayRefusal(404, symbols.sessionEnded)
      : error instanceof RelayRefusal
        ? error
        : new RelayRefusal(502, 'Orca couldn’t reach this tool’s server.')
  if (refusal.status >= 500 && label) {
    console.warn(`[bot-tool-relay] ${label} failed: ${refusal.message}`)
  }
  res.writeHead(refusal.status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: refusal.message }))
}
