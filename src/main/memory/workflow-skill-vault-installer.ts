// Approved workflow skill vault installation & runtime probe failure auto-demotion (SRC-34 + M-01).
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { isValidVaultSkillId } from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { promoteApprovedSkillScript } from '../bot-capabilities/skill-script-promotion'
import { unmountSkillFromBot } from '../bot-capabilities/skill-vault-store'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import {
  assertContainedMemoryPath,
  resolveMemoryRoot,
  sharedDirectory
} from './three-domain-memory-root'

export type CheckScriptLanguage = 'node' | 'powershell' | 'sh'

export type ApprovedSkillVaultInstallPayload = {
  slug: string
  trigger: string
  roles: string[]
  stepsMd: string
  scriptLanguage: CheckScriptLanguage
  checkScriptContent: string
}

export type InstalledVaultWorkflowSkill = {
  slug: string
  skillDir: string
  skillMarkdownPath: string
  checkScriptPath: string
}

export type WorkflowSkillProbeOutcomeInput = {
  slug: string
  passed: boolean
  memoryRoot?: string
  botId?: string
  botHome?: string
  db?: OrchestrationDb | null
  userDataPath?: string
}

export type WorkflowSkillProbeOutcomeResult = {
  slug: string
  passed: boolean
  newFailCount: number
  demotedTo: 'verified' | 'candidate' | null
  unmountedFromBot: boolean
}

export function scriptExtensionFor(language: CheckScriptLanguage): string {
  switch (language) {
    case 'powershell':
      return '.ps1'
    case 'sh':
      return '.sh'
    case 'node':
      return '.mjs'
  }
}

export function controlPlaneCheckScriptPath(
  slug: string,
  language: CheckScriptLanguage,
  userDataPath: string = getProfileUserDataPath()
): string {
  if (!isValidVaultSkillId(slug)) {
    throw new OrchestrationError('invalid_argument', `Invalid workflow skill slug: "${slug}".`)
  }
  return join(
    userDataPath,
    'control-plane',
    'scripts',
    `check.${slug}${scriptExtensionFor(language)}`
  )
}

/**
 * Installs an Owner-approved workflow skill via the unified `promoteApprovedSkillScript` engine
 * (`<userData>/skill-vault/<slug>/SKILL.md` + `<userData>/control-plane/scripts/check.<slug>.<ext>`),
 * then transitions `shared/workflows/<slug>.md` from `candidate|verified` to `skill`.
 */
export async function installApprovedWorkflowSkillToVault(
  payload: ApprovedSkillVaultInstallPayload,
  options: { userDataPath?: string; memoryRoot?: string; platform?: NodeJS.Platform } = {}
): Promise<InstalledVaultWorkflowSkill> {
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  const ext = scriptExtensionFor(payload.scriptLanguage)
  const expectedScriptPath = controlPlaneCheckScriptPath(
    payload.slug,
    payload.scriptLanguage,
    userDataPath
  )
  const safeDescription = payload.trigger
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 200)
  const skillMarkdown = [
    '---',
    `name: ${payload.slug}`,
    `description: "${safeDescription.replace(/"/g, "'")}"`,
    '---',
    '',
    `# ${payload.slug}`,
    '',
    payload.stepsMd.trim(),
    '',
    '## Step 1 Verification Script',
    `- Script: \`${expectedScriptPath}\``
  ].join('\n')

  const promoted = await promoteApprovedSkillScript({
    slug: payload.slug,
    skillMarkdown,
    checkScriptName: `check${ext}`,
    checkScriptContent: payload.checkScriptContent,
    interpreter: payload.scriptLanguage,
    userDataPath,
    platform: options.platform
  })
  const checkScriptPath = promoted.checkScriptPath ?? expectedScriptPath
  const skillMarkdownPath = join(promoted.vaultSkillDir, 'SKILL.md')

  if (options.memoryRoot) {
    const wfPath = assertContainedMemoryPath(
      options.memoryRoot,
      join(sharedDirectory(options.memoryRoot), 'workflows', `${payload.slug}.md`)
    )
    const raw = await fsp.readFile(wfPath, 'utf8').catch(() => null)
    if (raw) {
      const updated = raw.replace(/^status:\s*(candidate|verified)\b/m, 'status: skill')
      if (updated !== raw) {
        await writeFileDurable(durableWriteTempPath(wfPath), wfPath, updated)
      }
    }
  }

  return {
    slug: promoted.slug,
    skillDir: promoted.vaultSkillDir,
    skillMarkdownPath,
    checkScriptPath
  }
}

function removeSkillFromSqlBundle(db: OrchestrationDb, botId: string, slug: string): boolean {
  const rawRow = db.db
    .prepare('SELECT bundle_json FROM bot_capability_bundles WHERE bot_id = ?')
    .get(botId)
  if (!rawRow || typeof rawRow.bundle_json !== 'string' || rawRow.bundle_json === '{}') {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(rawRow.bundle_json)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('toolkit' in parsed) ||
      !parsed.toolkit ||
      typeof parsed.toolkit !== 'object' ||
      !('vaultSkillIds' in parsed.toolkit) ||
      !Array.isArray(parsed.toolkit.vaultSkillIds) ||
      !parsed.toolkit.vaultSkillIds.includes(slug)
    ) {
      return false
    }
    const filtered = parsed.toolkit.vaultSkillIds.filter((id: unknown) => id !== slug)
    const nextBundle = { ...parsed, toolkit: { ...parsed.toolkit, vaultSkillIds: filtered } }
    runLifecycleWriteTransaction(db.db, 'auto_unmount_broken_workflow_skill', () => {
      db.db
        .prepare(
          'UPDATE bot_capability_bundles SET bundle_json = ?, updated_at = ? WHERE bot_id = ?'
        )
        .run(JSON.stringify(nextBundle), new Date().toISOString(), botId)
    })
    return true
  } catch {
    return false
  }
}

/**
 * Feedback hook for Step 1 `vault_skill_check_script`: on runtime failure, increments `fail`
 * in `shared/workflows/<slug>.md`, auto-demotes `skill -> verified` (or `verified -> candidate`),
 * and auto-unmounts the broken skill from the affected bot & SQLite capability bundle.
 */
export async function recordWorkflowSkillProbeOutcome(
  input: WorkflowSkillProbeOutcomeInput
): Promise<WorkflowSkillProbeOutcomeResult> {
  const memoryRoot = resolveMemoryRoot({ memoryRootOverride: input.memoryRoot })
  const wfPath = assertContainedMemoryPath(
    memoryRoot,
    join(sharedDirectory(memoryRoot), 'workflows', `${input.slug}.md`)
  )
  const raw = await fsp.readFile(wfPath, 'utf8').catch(() => null)
  let newFailCount = input.passed ? 0 : 1
  let demotedTo: 'verified' | 'candidate' | null = null

  if (raw) {
    const failMatch = /^fail:\s*(\d+)/m.exec(raw)
    const successMatch = /^success:\s*(\d+)/m.exec(raw)
    const statusMatch = /^status:\s*(candidate|verified|skill)/m.exec(raw)
    const currentFail = failMatch ? Number(failMatch[1]) : 0
    const currentSuccess = successMatch ? Number(successMatch[1]) : 0
    const currentStatus = statusMatch?.[1] ?? 'verified'

    let updated = raw
    if (input.passed) {
      newFailCount = currentFail
      updated = updated.replace(/^success:\s*\d+/m, `success: ${currentSuccess + 1}`)
    } else {
      newFailCount = currentFail + 1
      updated = updated.replace(/^fail:\s*\d+/m, `fail: ${newFailCount}`)
      if (currentStatus === 'skill') {
        demotedTo = 'verified'
        updated = updated.replace(/^status:\s*skill/m, 'status: verified')
      } else if (currentStatus === 'verified' && newFailCount >= 2) {
        demotedTo = 'candidate'
        updated = updated.replace(/^status:\s*verified/m, 'status: candidate')
      }
    }
    if (updated !== raw) {
      await writeFileDurable(durableWriteTempPath(wfPath), wfPath, updated)
    }
  } else if (!input.passed) {
    demotedTo = 'verified'
  }

  let unmountedFromBot = false
  if (!input.passed && input.botHome) {
    const unmounted = await unmountSkillFromBot({
      botHome: input.botHome,
      skillId: input.slug
    }).catch(() => null)
    if (unmounted?.removed) {
      unmountedFromBot = true
    }
  }
  if (
    !input.passed &&
    input.db &&
    input.botId &&
    removeSkillFromSqlBundle(input.db, input.botId, input.slug)
  ) {
    unmountedFromBot = true
  }

  return { slug: input.slug, passed: input.passed, newFailCount, demotedTo, unmountedFromBot }
}
