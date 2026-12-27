// Live Step 1 probe input derivation, SCOPE.md redline loader, and blind verifier resolution (SRC-15/B-03).
import { execFile as nodeExecFile } from 'node:child_process'
import * as fsp from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type {
  BotCapabilityBundle,
  BotCapabilityMandateTier
} from '#shared/bot-capabilities/bot-capabilities-types'
import type { WatchdogLeaseRecord } from '../../../../bots/execution-surface-provisioner'
import {
  readScopeIndexWithFallback,
  resolveMemoryRoot
} from '../../../../memory/three-domain-memory-root'
import type {
  BlindEvidenceBundle,
  StagedArtifactForProbe,
  VerifierProviderKind,
  VerifierReadOnlyPlan,
  VerifierVerdict
} from './composable-verification-gate'

export type LiveBlindVerifierRunner = (args: {
  bundle: BlindEvidenceBundle
  readOnlyPlan: VerifierReadOnlyPlan
  verifierProviderKind: VerifierProviderKind
}) => Promise<VerifierVerdict>

let registeredLiveVerifierRunner: LiveBlindVerifierRunner | null = null
let registeredVerifierProviderResolver: (() => VerifierProviderKind) | null = null

/** Registers the host's live blind verifier turn dispatcher (respecting default configured Agent). */
export function registerLiveBlindVerifierDispatcher(
  runner: LiveBlindVerifierRunner | null,
  providerResolver?: (() => VerifierProviderKind) | null
): void {
  registeredLiveVerifierRunner = runner
  if (providerResolver !== undefined) {
    registeredVerifierProviderResolver = providerResolver
  }
}

export function mapAgentProviderToVerifierKind(
  provider: string | null | undefined
): VerifierProviderKind {
  const normalized = provider?.trim().toLowerCase() ?? ''
  if (
    normalized === 'claude' ||
    normalized === 'codex' ||
    normalized === 'pi' ||
    normalized === 'acp'
  ) {
    return normalized
  }
  return 'other'
}

export function resolveConfiguredVerifierProviderKind(): VerifierProviderKind {
  return registeredVerifierProviderResolver?.() ?? 'other'
}

/** Extracts `## 红线` (or `## Redlines`) section from SCOPE.md markdown. */
export function extractScopeRedlinesFromMarkdown(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((line) => /^##\s+(?:红线|Redlines)\s*$/i.test(line.trim()))
  if (start === -1) {
    return ''
  }
  const collected: string[] = []
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!
    if (/^##\s+/.test(line.trim())) {
      break
    }
    collected.push(line)
  }
  return collected.join('\n').trim()
}

export async function loadLiveScopeRedlines(
  scopeKey: string,
  memoryRoot?: string
): Promise<string> {
  try {
    const root = resolveMemoryRoot({ memoryRootOverride: memoryRoot })
    const read = await readScopeIndexWithFallback(root, scopeKey)
    if (!read.exists || !read.content) {
      return ''
    }
    return extractScopeRedlinesFromMarkdown(read.content)
  } catch {
    return ''
  }
}

function parseMountedWorktreeRepos(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null || !('worktreeRepos' in parsed)) {
      return []
    }
    return Array.isArray(parsed.worktreeRepos)
      ? parsed.worktreeRepos.filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0
        )
      : []
  } catch {
    return []
  }
}

export function deriveHasStateMutation(
  lease: WatchdogLeaseRecord,
  taskMandateTier: BotCapabilityMandateTier | null,
  bundle: BotCapabilityBundle | null
): boolean {
  if (lease.surfaceLockKey !== null || lease.primarySurfaceKind === 'exclusive_resource') {
    return true
  }
  if (taskMandateTier === 'M2_REVERSIBLE_ROUTINE' || taskMandateTier === 'M3_HIGH_IMPACT_GATED') {
    return true
  }
  return bundle?.policyAndProbes.verificationProbes.includes('stateful_ops_receipt') === true
}

function toPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** Extracts a structured stateful ops receipt from a fenced JSON block or staged `.json` artifact. */
export async function extractStatefulReceiptInput(
  replyBody: string,
  artifacts: readonly StagedArtifactForProbe[]
): Promise<{
  receiptData: Record<string, unknown> | null
  evidenceArtifactPaths: string[]
}> {
  let receiptData: Record<string, unknown> | null = null
  const jsonBlocks = [...replyBody.matchAll(/```json\s*([\s\S]*?)```/gi)]
  for (const block of jsonBlocks) {
    try {
      const parsed = toPlainObject(JSON.parse(block[1]!))
      if (!parsed) {
        continue
      }
      const nested = toPlainObject(parsed.receipt)
      if (nested) {
        receiptData = nested
        break
      }
      if ('resourceKey' in parsed || 'action' in parsed || 'status' in parsed) {
        receiptData = parsed
        break
      }
    } catch {
      // Ignore malformed non-receipt JSON blocks.
    }
  }
  if (!receiptData) {
    for (const artifact of artifacts) {
      if (extname(artifact.name).toLowerCase() !== '.json') {
        continue
      }
      try {
        const raw = await fsp.readFile(artifact.absolutePath, 'utf8')
        const parsed = toPlainObject(JSON.parse(raw))
        const candidate = parsed ? (toPlainObject(parsed.receipt) ?? parsed) : null
        if (
          candidate &&
          ('resourceKey' in candidate || 'action' in candidate || 'status' in candidate)
        ) {
          receiptData = candidate
          break
        }
      } catch {
        // Ignore unreadable JSON artifact.
      }
    }
  }
  return {
    receiptData,
    evidenceArtifactPaths: artifacts.map((artifact) => artifact.absolutePath)
  }
}

function listGitChangedFiles(repoPath: string): Promise<string[]> {
  return new Promise((resolvePromise) => {
    nodeExecFile(
      'git',
      ['-C', repoPath, 'status', '--porcelain'],
      { shell: false, timeout: 10_000, windowsHide: true },
      (error, stdout) => {
        if (error || !stdout) {
          resolvePromise([])
          return
        }
        const files = String(stdout)
          .split(/\r?\n/)
          .map((line) => line.slice(3).trim())
          .filter(Boolean)
          .map((rel) => resolve(repoPath, rel))
        resolvePromise(files)
      }
    )
  })
}

export async function resolveLiveWorktreeCheck(
  mountedResourcesJson: string
): Promise<{ changedFilePaths: string[] } | undefined> {
  const worktreeRepos = parseMountedWorktreeRepos(mountedResourcesJson)
  if (worktreeRepos.length === 0) {
    return undefined
  }
  const changedFilePaths: string[] = []
  for (const repo of worktreeRepos) {
    const stat = await fsp.stat(repo).catch(() => null)
    if (!stat?.isDirectory()) {
      continue
    }
    changedFilePaths.push(...(await listGitChangedFiles(repo)))
  }
  return { changedFilePaths }
}

const SCRIPT_INTERPRETER_BY_EXT: Readonly<Record<string, string>> = {
  '.mjs': 'node',
  '.js': 'node',
  '.sh': 'bash',
  '.ps1': 'pwsh',
  '.py': 'python3'
}

export async function resolveApprovedVaultCheckScript(
  userDataPath: string,
  targetBot: string
): Promise<{ scriptPath: string; program?: string } | undefined> {
  const scriptsDir = join(userDataPath, 'control-plane', 'scripts')
  const entries = await fsp.readdir(scriptsDir).catch(() => [])
  const exactPrefix = `check.${targetBot}.`
  const match =
    entries.find((name) => name.startsWith(exactPrefix)) ??
    entries.find((name) => name.startsWith('check.'))
  if (!match) {
    return undefined
  }
  const ext = extname(match).toLowerCase()
  const program = SCRIPT_INTERPRETER_BY_EXT[ext]
  return { scriptPath: join(scriptsDir, match), ...(program ? { program } : {}) }
}

export function extractWorkflowCandidateFromReply(
  replyBody: string,
  taskSpec: string,
  askId: string
): { title: string; trigger: string; steps: string[] } | null {
  const steps = replyBody
    .split(/\r?\n/)
    .map((line) => /^\s*\d+\.\s+(.+)$/.exec(line)?.[1]?.trim() ?? '')
    .filter((step) => step.length > 0)
    .slice(0, 8)
  if (steps.length < 2) {
    return null
  }
  const title = taskSpec.trim().split(/\r?\n/)[0]?.slice(0, 80) || `Verified workflow ${askId}`
  return { title, trigger: taskSpec.trim().slice(0, 160), steps }
}

/** Parses a verifier agent response (`VERDICT: PASS|REJECT` or JSON) into a structured VerifierVerdict. */
export function parseBlindVerifierVerdict(rawText: string): VerifierVerdict {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(rawText)
  try {
    const parsed = toPlainObject(JSON.parse(fenced ? fenced[1]! : rawText))
    if (parsed && (parsed.verdict === 'PASS' || parsed.verdict === 'REJECT')) {
      const reasons = Array.isArray(parsed.reasons)
        ? parsed.reasons.filter((r): r is string => typeof r === 'string')
        : []
      return { verdict: parsed.verdict, reasons }
    }
  } catch {
    // Fall through to line-based verdict parsing.
  }
  const upper = rawText.toUpperCase()
  if (upper.includes('VERDICT: REJECT') || upper.includes('VERDICT:REJECT')) {
    return { verdict: 'REJECT', reasons: [rawText.trim().slice(0, 240)] }
  }
  if (upper.includes('VERDICT: PASS') || upper.includes('VERDICT:PASS')) {
    return { verdict: 'PASS', reasons: [] }
  }
  return { verdict: 'REJECT', reasons: ['Blind verifier returned an unparseable verdict.'] }
}

/** Resolves the live blind verifier runner for M2+ dispatches (registered host dispatcher or structured fallback). */
export function resolveLiveBlindVerifierRunner(
  verifierProviderKind: VerifierProviderKind
): (args: {
  bundle: BlindEvidenceBundle
  readOnlyPlan: VerifierReadOnlyPlan
}) => Promise<VerifierVerdict> {
  if (registeredLiveVerifierRunner) {
    const runner = registeredLiveVerifierRunner
    return (args) => runner({ ...args, verifierProviderKind })
  }
  return async ({ bundle, readOnlyPlan }) => {
    if (!readOnlyPlan.readOnlyEvidenceDirOnly) {
      return { verdict: 'REJECT', reasons: ['Verifier must execute under ReadOnlySessionMode.'] }
    }
    if (!bundle.prompt.trim()) {
      return { verdict: 'REJECT', reasons: ['Blind evidence bundle is empty.'] }
    }
    return { verdict: 'PASS', reasons: [] }
  }
}
