import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { SkillSummariesFile } from '../../shared/bot-capabilities/bot-capabilities-types'
import {
  clampSkillSummaryText,
  isValidSkillSummaryKey,
  normalizePathForSkillDedup,
  normalizeSkillSummaryKey,
  sanitizeSkillSummaryKey,
  sanitizeSkillSummaryText
} from '../../shared/bot-capabilities/bot-capabilities-sanitizers'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

export const SKILL_SUMMARIES_FILENAME = 'skill-summaries.json'

const writeQueues = new Map<string, Promise<void>>()

export function skillSummariesFilePath(userDataPath: string = getProfileUserDataPath()): string {
  return join(userDataPath, SKILL_SUMMARIES_FILENAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function createNullProtoSummaries(): Record<string, string> {
  const map: Record<string, string> = Object.create(null)
  return map
}

function sortSummaries(summaries: Readonly<Record<string, string>>): Record<string, string> {
  const sorted = createNullProtoSummaries()
  for (const key of Object.keys(summaries).sort((a, b) => a.localeCompare(b))) {
    if (isValidSkillSummaryKey(key) && Object.hasOwn(summaries, key)) {
      sorted[key] = summaries[key]
    }
  }
  return sorted
}

function parseSummariesPayload(
  raw: string
): { ok: true; file: SkillSummariesFile } | { ok: false; error: Error } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      error: new Error(
        `Skill summaries store contains invalid JSON: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  if (!isRecord(parsed) || !isRecord(parsed.summaries)) {
    return { ok: false, error: new Error('Skill summaries store has an invalid structure.') }
  }
  const entries = createNullProtoSummaries()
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
  return { ok: true, file: { version: 1, summaries: sortSummaries(entries) } }
}

/** Serializes write operations per normalized store file path to prevent lost concurrent updates. */
function serializeFileWrite<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const queueKey = normalizePathForSkillDedup(resolve(filePath))
  const previous = writeQueues.get(queueKey) ?? Promise.resolve()
  const resultPromise = previous.then(task, task)
  const settledTail = resultPromise.then(
    () => undefined,
    () => undefined
  )
  writeQueues.set(queueKey, settledTail)
  void settledTail.then(() => {
    if (writeQueues.get(queueKey) === settledTail) {
      writeQueues.delete(queueKey)
    }
  })
  return resultPromise
}

export async function readSkillSummaries(
  userDataPath: string = getProfileUserDataPath()
): Promise<SkillSummariesFile> {
  const filePath = skillSummariesFilePath(userDataPath)
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = parseSummariesPayload(raw)
    return parsed.ok ? parsed.file : { version: 1, summaries: createNullProtoSummaries() }
  } catch {
    return { version: 1, summaries: createNullProtoSummaries() }
  }
}

/** Strict reader for write paths: only missing files default to empty; IO/JSON errors throw. */
async function readSkillSummariesForWrite(filePath: string): Promise<SkillSummariesFile> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { version: 1, summaries: createNullProtoSummaries() }
    }
    throw error
  }
  const parsed = parseSummariesPayload(raw)
  if (!parsed.ok) {
    throw parsed.error
  }
  return parsed.file
}

async function writeSkillSummaries(file: SkillSummariesFile, filePath: string): Promise<void> {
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
  const filePath = skillSummariesFilePath(userDataPath)
  return serializeFileWrite(filePath, async () => {
    const current = await readSkillSummariesForWrite(filePath)
    const nextSummaries = createNullProtoSummaries()
    Object.assign(nextSummaries, current.summaries)
    nextSummaries[key] = summary
    await writeSkillSummaries({ version: 1, summaries: nextSummaries }, filePath)
    return { key, summary }
  })
}

export async function removeSkillSummary(
  rawKey: string,
  userDataPath: string = getProfileUserDataPath()
): Promise<{ key: string; removed: boolean }> {
  const key = sanitizeSkillSummaryKey(rawKey)
  const filePath = skillSummariesFilePath(userDataPath)
  return serializeFileWrite(filePath, async () => {
    const current = await readSkillSummariesForWrite(filePath)
    if (!Object.hasOwn(current.summaries, key)) {
      return { key, removed: false }
    }
    const nextSummaries = createNullProtoSummaries()
    Object.assign(nextSummaries, current.summaries)
    delete nextSummaries[key]
    await writeSkillSummaries({ version: 1, summaries: nextSummaries }, filePath)
    return { key, removed: true }
  })
}
