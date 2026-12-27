// Approved skill & check script promotion into <userData>/skill-vault/<slug>/ and <userData>/control-plane/scripts/ (M-01 / SRC-24).
import { cp, lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import {
  isPathEqualOrUnder,
  isValidVaultSkillId
} from '#shared/bot-capabilities/bot-capabilities-sanitizers'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'
import { assertNoSymlinksWithinSkillDir, skillVaultDirectory } from './skill-vault-store'

const ALLOWED_CHECK_SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.sh', '.ps1', '.py'])
const ALLOWED_CHECK_SCRIPT_INTERPRETERS = new Set([
  'pwsh',
  'powershell',
  'bash',
  'sh',
  'node',
  'bun',
  'python3'
])

export type PromoteSkillScriptInput = {
  slug: string
  sourceDir?: string
  skillMarkdown?: string
  checkScriptPath?: string
  checkScriptName?: string
  checkScriptContent?: string
  interpreter?: string
  userDataPath?: string
  platform?: NodeJS.Platform
}

export type PromoteSkillScriptResult = {
  slug: string
  vaultSkillDir: string
  checkScriptPath: string | null
}

function assertAllowedCheckScriptInterpreter(interpreter: string | undefined): void {
  if (!interpreter?.trim()) {
    return
  }
  const normalized = basename(interpreter.trim())
    .toLowerCase()
    .replace(/\.exe$/, '')
  if (!ALLOWED_CHECK_SCRIPT_INTERPRETERS.has(normalized)) {
    throw new OrchestrationError(
      'invalid_skill_promotion_script',
      `Disallowed check script interpreter: ${interpreter}`
    )
  }
}

function assertAllowedCheckScriptExtension(fileName: string): string {
  const ext = extname(fileName).toLowerCase()
  if (!ALLOWED_CHECK_SCRIPT_EXTENSIONS.has(ext)) {
    throw new OrchestrationError(
      'invalid_skill_promotion_script',
      `Disallowed check script extension "${ext || '(none)'}" for ${fileName}.`
    )
  }
  return ext
}

async function resolveSafeCheckScriptSource(
  rawPath: string,
  requiredRoot: string | null,
  platform: NodeJS.Platform
): Promise<{ canonicalPath: string; ext: string }> {
  const stat = await lstat(rawPath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    throw new OrchestrationError(
      'invalid_skill_promotion_script',
      'Check script source must be an existing regular non-symlink file.'
    )
  }
  const canonicalPath = await realpath(rawPath)
  if (requiredRoot && !isPathEqualOrUnder(canonicalPath, requiredRoot, platform)) {
    throw new OrchestrationError(
      'invalid_skill_promotion_script',
      'Check script path escapes the approved skill source directory.'
    )
  }
  const ext = assertAllowedCheckScriptExtension(basename(canonicalPath))
  return { canonicalPath, ext }
}

async function discoverCheckScriptInDir(canonicalDir: string): Promise<string | null> {
  const entries = await readdir(canonicalDir, { withFileTypes: true })
  const matches = entries
    .filter((entry) => entry.isFile() && /^check\./i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
  if (matches.length === 0) {
    return null
  }
  return join(canonicalDir, matches[0]!)
}

async function copyCheckScriptToControlPlane(options: {
  slug: string
  ext: string
  userDataPath: string
  platform: NodeJS.Platform
  sourceFilePath?: string
  inlineContent?: string
}): Promise<string> {
  const scriptsRoot = join(options.userDataPath, 'control-plane', 'scripts')
  await mkdir(scriptsRoot, { recursive: true })
  const canonicalScriptsRoot = await realpath(scriptsRoot)
  const destFileName = `check.${options.slug}${options.ext}`
  const destPath = resolve(canonicalScriptsRoot, destFileName)
  if (
    !isPathEqualOrUnder(destPath, canonicalScriptsRoot, options.platform) ||
    destPath === canonicalScriptsRoot
  ) {
    throw new OrchestrationError(
      'invalid_skill_promotion_script',
      `Invalid control-plane script destination for ${options.slug}.`
    )
  }
  await (options.sourceFilePath
    ? cp(options.sourceFilePath, destPath, { force: true })
    : writeFileDurable(durableWriteTempPath(destPath), destPath, options.inlineContent ?? ''))
  return destPath
}

/**
 * Promotes an approved skill into `<userData>/skill-vault/<slug>/` and copies any verified
 * `check.*` script into `<userData>/control-plane/scripts/check.<slug>.<ext>`.
 */
export async function promoteApprovedSkillScript(
  input: PromoteSkillScriptInput
): Promise<PromoteSkillScriptResult> {
  const slug = input.slug.trim()
  if (!isValidVaultSkillId(slug)) {
    throw new OrchestrationError(
      'invalid_skill_promotion_slug',
      `Invalid skill slug for promotion: "${input.slug}".`
    )
  }
  assertAllowedCheckScriptInterpreter(input.interpreter)

  const platform = input.platform ?? process.platform
  const userDataPath = input.userDataPath ?? getProfileUserDataPath()
  const sourceDir = input.sourceDir?.trim()
  const inlineMarkdown = input.skillMarkdown?.trim()
  if (!sourceDir && !inlineMarkdown) {
    throw new OrchestrationError(
      'invalid_skill_promotion_source',
      'Skill promotion requires a valid sourceDir or skillMarkdown payload.'
    )
  }

  let canonicalSourceDir: string | null = null
  let checkSource: { canonicalPath: string; ext: string } | null = null
  if (sourceDir) {
    const dirStat = await lstat(sourceDir).catch(() => null)
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new OrchestrationError(
        'invalid_skill_promotion_source',
        'Skill promotion sourceDir must be an existing non-symlink directory.'
      )
    }
    canonicalSourceDir = await realpath(sourceDir)
    const skillMdStat = await lstat(join(canonicalSourceDir, 'SKILL.md')).catch(() => null)
    if (!skillMdStat || skillMdStat.isSymbolicLink() || !skillMdStat.isFile()) {
      throw new OrchestrationError(
        'invalid_skill_promotion_source',
        'Skill promotion sourceDir must contain a regular non-symlink SKILL.md.'
      )
    }
    try {
      await assertNoSymlinksWithinSkillDir(canonicalSourceDir, canonicalSourceDir, platform)
    } catch (error) {
      throw new OrchestrationError(
        'invalid_skill_promotion_source',
        error instanceof Error ? error.message : 'Symlinks are forbidden inside promoted skills.'
      )
    }
    const explicitScript = input.checkScriptPath?.trim()
    const resolvedScriptPath = explicitScript
      ? resolve(canonicalSourceDir, explicitScript)
      : await discoverCheckScriptInDir(canonicalSourceDir)
    if (resolvedScriptPath) {
      checkSource = await resolveSafeCheckScriptSource(
        resolvedScriptPath,
        explicitScript ? null : canonicalSourceDir,
        platform
      )
    }
  } else if (input.checkScriptPath?.trim()) {
    checkSource = await resolveSafeCheckScriptSource(input.checkScriptPath.trim(), null, platform)
  }

  let inlineCheckExt: string | null = null
  if (!checkSource && typeof input.checkScriptContent === 'string') {
    const scriptName = input.checkScriptName?.trim() || 'check.mjs'
    inlineCheckExt = assertAllowedCheckScriptExtension(scriptName)
  }

  const vaultDir = skillVaultDirectory(userDataPath)
  await mkdir(vaultDir, { recursive: true })
  const canonicalVaultDir = await realpath(vaultDir)
  const targetSkillDir = resolve(canonicalVaultDir, slug)
  if (
    !isPathEqualOrUnder(targetSkillDir, canonicalVaultDir, platform) ||
    targetSkillDir === canonicalVaultDir
  ) {
    throw new OrchestrationError(
      'invalid_skill_promotion_slug',
      `Target vault path escapes skill-vault for "${slug}".`
    )
  }

  if (canonicalSourceDir) {
    await rm(targetSkillDir, { recursive: true, force: true })
    await cp(canonicalSourceDir, targetSkillDir, { recursive: true })
  } else {
    await mkdir(targetSkillDir, { recursive: true })
    const skillFile = join(targetSkillDir, 'SKILL.md')
    await writeFileDurable(durableWriteTempPath(skillFile), skillFile, `${inlineMarkdown}\n`)
  }

  let promotedCheckPath: string | null = null
  if (checkSource) {
    promotedCheckPath = await copyCheckScriptToControlPlane({
      slug,
      ext: checkSource.ext,
      userDataPath,
      platform,
      sourceFilePath: checkSource.canonicalPath
    })
  } else if (inlineCheckExt !== null && typeof input.checkScriptContent === 'string') {
    promotedCheckPath = await copyCheckScriptToControlPlane({
      slug,
      ext: inlineCheckExt,
      userDataPath,
      platform,
      inlineContent: input.checkScriptContent
    })
  }

  clearSkillDiscoveryCaches()
  return {
    slug,
    vaultSkillDir: targetSkillDir,
    checkScriptPath: promotedCheckPath
  }
}
