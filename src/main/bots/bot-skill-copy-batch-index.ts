import { normalizeSkillEntryKey } from './bot-skill-copy-tree'

export async function* mapInChunks<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>
) {
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size)
    const results = await Promise.all(chunk.map(run))
    for (let j = 0; j < chunk.length; j += 1) {
      yield { item: chunk[j], result: results[j] }
    }
  }
}

export function indexByKey<T>(
  entries: Iterable<[string, T]>,
  platform: NodeJS.Platform
): Map<string, { name: string; record: T }> {
  return new Map(
    [...entries].map(([name, record]) => [normalizeSkillEntryKey(name, platform), { name, record }])
  )
}
