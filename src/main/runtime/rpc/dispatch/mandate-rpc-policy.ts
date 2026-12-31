// Feature flags and RPC write/connector classification for Scheme B mandate gateway (SRC-14).
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'

export type MandateGatewayMode = 'enforce' | 'audit_only' | 'off'

export function resolveMandateGatewayMode(
  env: NodeJS.ProcessEnv = process.env
): MandateGatewayMode {
  const raw = env.ORCA_MANDATE_GATEWAY_ENFORCE?.trim().toLowerCase()
  if (!raw || raw === '1' || raw === 'true' || raw === 'enforce') {
    return 'enforce'
  }
  if (raw === 'audit_only' || raw === 'audit') {
    return 'audit_only'
  }
  if (raw === '0' || raw === 'false' || raw === 'off') {
    return 'off'
  }
  return 'enforce'
}

export function isM3TwoPhaseGrantEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.ORCA_M3_2PC_GRANT?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off'
}

const DIRECT_CONNECTOR_WRITE_METHODS: ReadonlySet<string> = new Set([
  'connector.postOwner',
  'connector.reply',
  'connector.post',
  'slack.post',
  'slack.reply',
  'linear.createIssue',
  'linear.updateIssue',
  'google.sendMail',
  'google.createEvent',
  'bots.post',
  'bots.reply'
])

const CONNECTOR_ACT_WRITE_VERBS: ReadonlySet<string> = new Set([
  'post',
  'reply',
  'attach',
  'set',
  'pin',
  'canvas',
  'list',
  'scheduled',
  'react',
  'delete'
])

const READ_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  'harness.console.status',
  'harness.inbox.snapshot',
  'harness.programs.list',
  'memory.show',
  'memory.search',
  'memory.status',
  'bots.asks',
  'bots.capabilities.show',
  'bots.capabilities.cli.list',
  'bots.capabilities.skills.list',
  'orchestration.check',
  'orchestration.runList',
  'orchestration.runShow',
  'orchestration.taskList',
  'orchestration.workerList',
  'orchestration.workerShow',
  'orchestration.dispatchShow',
  'orchestration.reply',
  'orchestration.handback',
  'browser.snapshot',
  'browser.screenshot',
  'browser.tabList',
  'browser.tabShow',
  'browser.tabCurrent',
  'browser.console',
  'browser.network',
  'browser.get',
  'browser.is',
  'browser.find'
])

export const HIGH_IMPACT_M3_METHODS: ReadonlySet<string> = new Set([
  'connector.broadcast',
  'billing.charge',
  'account.changePassword',
  'account.delete'
])

/**
 * Strictly read-only shared structured-chat viewing RPCs that a human teammate (`bot-share`)
 * or owner teammate-view UI invokes to load and render a shared bot conversation.
 * Downstream `admitBotShareCall` / `admitTeammateCall` enforces `SHARE_BY_SESSION` /
 * `SHARE_SCOPED` / `SHARE_BY_ATTACHMENT` isolation immediately after the mandate gateway.
 */
export const BOT_SHARE_HUMAN_UI_CHAT_READ_METHODS: ReadonlySet<string> = new Set([
  'agentSession.history',
  'agentSession.subscribe',
  'agentSession.unsubscribe',
  'agentSession.liveTextShown',
  'agentSession.currentRequests',
  'agentSession.options',
  'agentSession.modelCatalog',
  'agentSession.item',
  'agentSession.find',
  'agentSession.earlierOperations',
  'agentSession.readVisual',
  'agentSession.readVisualImage',
  'agentSession.readDeliverableArtifact',
  'agentSession.subscribeStatus',
  'agentSession.subscribeTurnCompletions',
  'agentSessionAttachment.read',
  'agentSessionAttachment.readTextChunk'
])

export function isBotShareHumanUiChatReadMethod(method: string): boolean {
  return BOT_SHARE_HUMAN_UI_CHAT_READ_METHODS.has(method)
}

export function isDirectExternalConnectorWrite(method: string, params: unknown): boolean {
  if (DIRECT_CONNECTOR_WRITE_METHODS.has(method)) {
    return true
  }
  if (method === 'connector.act' && typeof params === 'object' && params !== null) {
    const verb = 'verb' in params && typeof params.verb === 'string' ? params.verb : ''
    if (CONNECTOR_ACT_WRITE_VERBS.has(verb)) {
      return true
    }
    const args =
      'args' in params && typeof params.args === 'object' && params.args !== null
        ? params.args
        : null
    if (verb === 'check' && args && 'join' in args && args.join === true) {
      return true
    }
  }
  return false
}

const BROWSER_WRITE_RPC_METHODS: ReadonlySet<string> = new Set([
  'browser.goto',
  'browser.click',
  'browser.dblclick',
  'browser.type',
  'browser.fill',
  'browser.select',
  'browser.selectAll',
  'browser.clear',
  'browser.check',
  'browser.uncheck',
  'browser.upload',
  'browser.keypress',
  'browser.press',
  'browser.hover',
  'browser.drag',
  'browser.focus',
  'browser.eval',
  'browser.exec',
  'browser.back',
  'browser.forward',
  'browser.download',
  'browser.certificate.proceed',
  'browser.tabSwitch',
  'browser.tabClose',
  'browser.tabOpen',
  'browser.tabNew',
  'browser.submit',
  'browser.input'
])

const AGENT_SESSION_WRITE_RPC_METHODS: ReadonlySet<string> = new Set([
  'agentSession.acknowledgeAttention',
  'agentSession.adoptCodexThreadNames',
  'agentSession.approveAutoReviewDenial',
  'agentSession.cancel',
  'agentSession.cancelUsageLimitContinue',
  'agentSession.close',
  'agentSession.continueInterrupted',
  'agentSession.conversationCommand',
  'agentSession.create',
  'agentSession.delete',
  'agentSession.ensure',
  'agentSession.mcpAppCallTool',
  'agentSession.mcpAppSetModelContext',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessagesResume',
  'agentSession.queuedMessagesSendAll',
  'agentSession.regenerateName',
  'agentSession.rename',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.restartContinue',
  'agentSession.restartResumableDismiss',
  'agentSession.restartResume',
  'agentSession.resumeUsageLimitContinue',
  'agentSession.reveal',
  'agentSession.rewind',
  'agentSession.send',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.skipAsyncQuestions',
  'agentSession.sleepWorkspace',
  'agentSession.threadGoal',
  'agentSessionAttachment.uploadAbort',
  'agentSessionAttachment.uploadAppend',
  'agentSessionAttachment.uploadCommit',
  'agentSessionAttachment.uploadStart',
  'agentSessionAttachment.uploadStream'
])

function isAgentSessionMcpWrite(params: unknown): boolean {
  if (typeof params !== 'object' || params === null || !('operation' in params)) {
    return true
  }
  const operation = Reflect.get(params, 'operation')
  if (typeof operation !== 'object' || operation === null || !('action' in operation)) {
    return true
  }
  return Reflect.get(operation, 'action') !== 'status'
}

export function isWriteRpcMethod(method: string, params: unknown): boolean {
  if (READ_ONLY_RPC_METHODS.has(method)) {
    return false
  }
  if (method === 'connector.act' && !isDirectExternalConnectorWrite(method, params)) {
    return false
  }
  if (method === 'agentSession.mcp') {
    return isAgentSessionMcpWrite(params)
  }
  if (AGENT_SESSION_WRITE_RPC_METHODS.has(method)) {
    return true
  }
  if (BROWSER_WRITE_RPC_METHODS.has(method)) {
    return true
  }
  if (isDirectExternalConnectorWrite(method, params)) {
    return true
  }
  return (
    method.includes('.write') ||
    method.includes('.create') ||
    method.includes('.delete') ||
    method.includes('.update') ||
    method.includes('.set') ||
    method.includes('.post') ||
    method.includes('.send') ||
    HIGH_IMPACT_M3_METHODS.has(method)
  )
}

/** Returns true when a standing program bound to this call is in read-only `observe` phase. */
export function isStandingProgramInObservePhase(
  db: OrchestrationDb,
  lookup: { programId?: string | null; scopeKey?: string | null; targetChatId?: string | null }
): boolean {
  const directProgramId = lookup.programId?.trim()
  if (directProgramId) {
    const row = db.db
      .prepare('SELECT phase FROM program_manifests WHERE program_id = ? LIMIT 1')
      .get(directProgramId)
    if (row?.phase === 'observe') {
      return true
    }
  }
  const directScopeKey = lookup.scopeKey?.trim()
  if (directScopeKey) {
    const row = db.db
      .prepare(
        `SELECT phase FROM program_manifests WHERE scope_key = ? AND phase = 'observe' LIMIT 1`
      )
      .get(directScopeKey)
    if (row?.phase === 'observe') {
      return true
    }
  }
  const targetChatId = lookup.targetChatId?.trim()
  if (targetChatId) {
    const bareSessionId = targetChatId.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
      ? targetChatId.slice(ORCA_SESSION_ADDRESS_PREFIX.length).trim()
      : targetChatId
    const prefixedSessionId = bareSessionId
      ? `${ORCA_SESSION_ADDRESS_PREFIX}${bareSessionId}`
      : targetChatId
    const row = db.db
      .prepare(
        `SELECT pm.phase FROM scope_anchor_bindings sab
         JOIN program_manifests pm ON pm.program_id = sab.program_id
         WHERE sab.target_chat_id IN (?, ?, ?) AND sab.status = 'active' AND pm.phase = 'observe'
         LIMIT 1`
      )
      .get(targetChatId, bareSessionId, prefixedSessionId)
    if (row?.phase === 'observe') {
      return true
    }
  }
  return false
}
