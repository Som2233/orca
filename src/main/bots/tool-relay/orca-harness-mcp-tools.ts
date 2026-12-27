// Static tool descriptors for built-in loopback `orca-harness-mcp` endpoint (SRC-14).

export type HarnessMcpToolDescriptor = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const HARNESS_MCP_CORE_TOOLS: readonly HarnessMcpToolDescriptor[] = [
  {
    name: 'orca_orchestration_reply',
    description: 'Reply to an assigned orchestration ask without spawning a shell.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, body: { type: 'string' } },
      required: ['id', 'body']
    }
  },
  {
    name: 'orca_orchestration_handback',
    description: 'Hand back an ask for misrouted, out_of_scope, or auth_challenge.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reason: { type: 'string' }, note: { type: 'string' } },
      required: ['id', 'reason']
    }
  },
  {
    name: 'orca_orchestration_status',
    description: 'Report silent progress status for the current dispatch.',
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string' }, item: { type: 'number' } },
      required: ['note']
    }
  },
  {
    name: 'orca_memory_show',
    description: 'Read a scope or shared memory document.',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string' }, page: { type: 'string' } },
      required: ['scope']
    }
  },
  {
    name: 'orca_memory_search',
    description: 'Search within bounded scope and shared memory.',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string' }, query: { type: 'string' } },
      required: ['scope', 'query']
    }
  },
  {
    name: 'orca_memory_note',
    description: 'Submit an atomic inbox memory note with host taint and source stamping.',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string' }, kind: { type: 'string' }, body: { type: 'string' } },
      required: ['scope', 'kind', 'body']
    }
  },
  {
    name: 'orca_memory_status',
    description: 'Inspect three-domain memory capacity and watermark status.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string' } } }
  },
  {
    name: 'orca_authorized_cli_exec',
    description:
      'Execute an allowlisted registered CLI via execFile(shell: false) with zero shell interpolation.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
        cwd: { type: 'string' },
        resourceKey: { type: 'string' }
      },
      required: ['command', 'args']
    }
  }
]

export const HARNESS_MCP_OPTIONAL_BROWSER_TOOLS: readonly HarnessMcpToolDescriptor[] = [
  {
    name: 'orca_browser_snapshot',
    description: 'Capture an accessibility snapshot from the optional built-in browser.',
    inputSchema: {
      type: 'object',
      properties: { resourceKey: { type: 'string' }, url: { type: 'string' } }
    }
  },
  {
    name: 'orca_browser_goto',
    description: 'Navigate the optional built-in browser within leased origin bounds.',
    inputSchema: {
      type: 'object',
      properties: { resourceKey: { type: 'string' }, url: { type: 'string' } },
      required: ['url']
    }
  },
  {
    name: 'orca_browser_click',
    description: 'Click an element in the optional built-in browser.',
    inputSchema: {
      type: 'object',
      properties: { resourceKey: { type: 'string' }, ref: { type: 'string' } },
      required: ['ref']
    }
  }
]
