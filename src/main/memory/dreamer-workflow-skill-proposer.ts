// Dreamer Step 6/7 live bridge: auto-runs counterexample self-test & proposes skill-vault promotion for eligible verified workflows (SRC-34 / M-01).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DreamReportNeedsYouItem,
  WorkflowAsset
} from '../../shared/memory/three-domain-memory-types'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { skillVaultDirectory } from '../bot-capabilities/skill-vault-store'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { parseWorkflowPage } from './dreamer-capacity-format'
import { sharedDirectory } from './three-domain-memory-root'
import {
  isWorkflowSkillProposalEnabled,
  selfTestAndProposeSkillExport,
  WORKFLOW_SKILL_MIN_DISTINCT_ITEMS,
  WORKFLOW_SKILL_MIN_SUCCESS,
  type CheckScriptLanguage,
  type SkillSelfTestFixture
} from './workflow-skill-exporter'

type WorkflowProposalSpec = {
  checkScriptContent: string
  scriptLanguage?: CheckScriptLanguage
  positiveFixture: SkillSelfTestFixture
  negativeFixture: SkillSelfTestFixture
}

function parseFixture(value: unknown): SkillSelfTestFixture | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const files: Record<string, string> = {}
  if (isPlainRecord(value.files)) {
    for (const [k, v] of Object.entries(value.files)) {
      if (typeof v === 'string') {
        files[k] = v
      }
    }
  }
  const args = Array.isArray(value.args)
    ? value.args.filter((item): item is string => typeof item === 'string')
    : undefined
  const env: Record<string, string> = {}
  if (isPlainRecord(value.env)) {
    for (const [k, v] of Object.entries(value.env)) {
      if (typeof v === 'string') {
        env[k] = v
      }
    }
  }
  return {
    ...(Object.keys(files).length > 0 ? { files } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {})
  }
}

function parseProposalSpec(raw: unknown): WorkflowProposalSpec | null {
  if (!isPlainRecord(raw) || typeof raw.checkScriptContent !== 'string') {
    return null
  }
  const positiveFixture = parseFixture(raw.positiveFixture)
  const negativeFixture = parseFixture(raw.negativeFixture)
  if (!positiveFixture || !negativeFixture) {
    return null
  }
  const lang =
    raw.scriptLanguage === 'powershell' ||
    raw.scriptLanguage === 'sh' ||
    raw.scriptLanguage === 'node'
      ? raw.scriptLanguage
      : undefined
  return {
    checkScriptContent: raw.checkScriptContent,
    ...(lang ? { scriptLanguage: lang } : {}),
    positiveFixture,
    negativeFixture
  }
}

async function readWorkflowProposalSpec(
  workflowsDir: string,
  slug: string,
  markdown: string
): Promise<WorkflowProposalSpec | null> {
  const sidecarPath = join(workflowsDir, `${slug}.check.json`)
  const sidecarRaw = await fsp.readFile(sidecarPath, 'utf8').catch(() => null)
  if (sidecarRaw) {
    try {
      const parsed = parseProposalSpec(JSON.parse(sidecarRaw))
      if (parsed) {
        return parsed
      }
    } catch {
      // Fall through to inline fenced block.
    }
  }
  const fenced = /```json\s+skill-check-proposal\s*([\s\S]*?)```/i.exec(markdown)
  if (!fenced) {
    return null
  }
  try {
    return parseProposalSpec(JSON.parse(fenced[1]!))
  } catch {
    return null
  }
}

function hasPendingSkillProposal(db: OrchestrationDb, slug: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 AS found FROM security_approval_requests
       WHERE approval_kind = 'skill_script_promotion'
         AND target_ref_id = ?
         AND status = 'pending'
       LIMIT 1`
    )
    .get(slug)
  return Boolean(row)
}

/**
 * Scans `shared/workflows/*.md` after Dreamer L2 writes and automatically runs
 * `selfTestAndProposeSkillExport` for any `verified` workflow meeting maturity thresholds
 * that provides a check script + positive/negative fixtures and is not yet installed/pending.
 */
export async function proposeEligibleWorkflowSkillsFromDreamer(options: {
  db: OrchestrationDb
  memoryRoot: string
  userDataPath: string
  now?: () => number
}): Promise<{ proposedSlugs: string[]; needsYouItems: DreamReportNeedsYouItem[] }> {
  if (!isWorkflowSkillProposalEnabled()) {
    return { proposedSlugs: [], needsYouItems: [] }
  }
  const workflowsDir = join(sharedDirectory(options.memoryRoot), 'workflows')
  const entries = await fsp.readdir(workflowsDir, { withFileTypes: true }).catch(() => [])
  const vaultRoot = skillVaultDirectory(options.userDataPath)
  const proposedSlugs: string[] = []
  const needsYouItems: DreamReportNeedsYouItem[] = []

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) {
      continue
    }
    const slug = entry.name.slice(0, -3)
    const raw = await fsp.readFile(join(workflowsDir, entry.name), 'utf8').catch(() => null)
    if (!raw) {
      continue
    }
    const meta = parseWorkflowPage(raw, slug)
    if (
      meta.status !== 'verified' ||
      meta.distinctItems < WORKFLOW_SKILL_MIN_DISTINCT_ITEMS ||
      meta.success < WORKFLOW_SKILL_MIN_SUCCESS ||
      meta.fail !== 0
    ) {
      continue
    }
    const alreadyInVault = await fsp
      .stat(join(vaultRoot, slug, 'SKILL.md'))
      .then((stat) => stat.isFile())
      .catch(() => false)
    if (alreadyInVault || hasPendingSkillProposal(options.db, slug)) {
      continue
    }
    const spec = await readWorkflowProposalSpec(workflowsDir, slug, raw)
    if (!spec) {
      continue
    }
    const workflow: WorkflowAsset = {
      slug,
      status: 'verified',
      trigger: meta.trigger,
      roles: meta.roles,
      projects: meta.projects,
      stepsMd: meta.body,
      evidence: meta.evidence,
      distinctItems: meta.distinctItems,
      success: meta.success,
      fail: meta.fail
    }
    const result = await selfTestAndProposeSkillExport({
      db: options.db,
      workflow,
      checkScriptContent: spec.checkScriptContent,
      scriptLanguage: spec.scriptLanguage,
      positiveFixture: spec.positiveFixture,
      negativeFixture: spec.negativeFixture,
      now: options.now
    })
    if (result.accepted) {
      proposedSlugs.push(slug)
      needsYouItems.push({
        kind: 'skill_script_promotion',
        summary: `Verified workflow "${slug}" passed counterexample self-test and awaits desktop Skill Vault approval (${result.approvalId})`,
        ref: `shared/workflows/${slug}.md`
      })
    }
  }

  return { proposedSlugs, needsYouItems }
}
