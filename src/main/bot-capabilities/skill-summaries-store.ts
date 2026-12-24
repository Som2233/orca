import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SkillSummariesFile } from '../../shared/bot-capabilities/bot-capabilities-types'
import {
  clampSkillSummaryText,
  isValidSkillSummaryKey,
  normalizeSkillSummaryKey,
  sanitizeSkillSummaryKey,
  sanitizeSkillSummaryText
} from '../../shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

export const SKILL_SUMMARIES_FILENAME = 'skill-summaries.json'

export function skillSummariesFilePath(userDataPath: string = getProfileUserDataPath()): string {
  return join(userDataPath, SKILL_SUMMARIES_FILENAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sortSummaries(summaries: Readonly<Record<string, string>>): Record<string, string> {
  const sorted: Record<string, string> = {}
  for (const key of Object.keys(summaries).sort((a, b) => a.localeCompare(b))) {
    sorted[key] = summaries[key]
  }
  return sorted
}

export async function readSkillSummaries(
  userDataPath: string = getProfileUserDataPath()
): Promise<SkillSummariesFile> {
  const filePath = skillSummariesFilePath(userDataPath)
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.summaries)) {
      return { version: 1, summaries: {} }
    }
    const entries: Record<string, string> = {}
    for (const [rawKey, rawValue] of Object.entries(parsed.summaries)) {
      if (typeof rawValue !== 'string') {
        continue
      }
      const key = normalizeSkillSummaryKey(rawKey)
      if (!isValidSkillSummaryKey(key)) {
        continue
      }
      const clamped = clampSkillSummaryText(rawValue)
      if (clamped) {
        entries[key] = clamped
      }
    }
    return { version: 1, summaries: sortSummaries(entries) }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { version: 1, summaries: {} }
    }
    return { version: 1, summaries: {} }
  }
}

async function writeSkillSummaries(file: SkillSummariesFile, userDataPath: string): Promise<void> {
  const filePath = skillSummariesFilePath(userDataPath)
  await mkdir(dirname(filePath), { recursive: true })
  const payload = `${JSON.stringify({ version: 1, summaries: sortSummaries(file.summaries) }, null, 2)}\n`
  await writeFileDurable(durableWriteTempPath(filePath), filePath, payload)
}

export async function setSkillSummary(
  rawKey: string,
  rawSummary: string,
  userDataPath: string = getProfileUserDataPath()
): Promise<{ key: string; summary: string }> {
  const key = sanitizeSkillSummaryKey(rawKey)
  const summary = sanitizeSkillSummaryText(rawSummary)
  const current = await readSkillSummaries(userDataPath)
  const nextSummaries = { ...current.summaries, [key]: summary }
  await writeSkillSummaries({ version: 1, summaries: nextSummaries }, userDataPath)
  return { key, summary }
}

export async function removeSkillSummary(
  rawKey: string,
  userDataPath: string = getProfileUserDataPath()
): Promise<{ key: string; removed: boolean }> {
  const key = sanitizeSkillSummaryKey(rawKey)
  const current = await readSkillSummaries(userDataPath)
  if (!Object.hasOwn(current.summaries, key)) {
    return { key, removed: false }
  }
  const nextSummaries = { ...current.summaries }
  delete nextSummaries[key]
  await writeSkillSummaries({ version: 1, summaries: nextSummaries }, userDataPath)
  return { key, removed: true }
}
