import { isPlainRecord } from '../../shared/validation/plain-record'

export type ScopeMetadataRecord = {
  scopeKey?: string
  repoKey?: string
  orcaRepoId?: string
  projectId?: string
  accountId?: string
  name?: string
  remotes?: string[]
  paths?: Record<string, string>
}

export function parseScopeMetadataRecord(value: unknown): ScopeMetadataRecord | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const remotes = Array.isArray(value.remotes)
    ? value.remotes.filter((entry): entry is string => typeof entry === 'string')
    : undefined
  let paths: Record<string, string> | undefined
  if (isPlainRecord(value.paths)) {
    paths = {}
    for (const [key, entry] of Object.entries(value.paths)) {
      if (typeof entry === 'string') {
        paths[key] = entry
      }
    }
  }
  return {
    ...(typeof value.scopeKey === 'string' ? { scopeKey: value.scopeKey } : {}),
    ...(typeof value.repoKey === 'string' ? { repoKey: value.repoKey } : {}),
    ...(typeof value.orcaRepoId === 'string' ? { orcaRepoId: value.orcaRepoId } : {}),
    ...(typeof value.projectId === 'string' ? { projectId: value.projectId } : {}),
    ...(typeof value.accountId === 'string' ? { accountId: value.accountId } : {}),
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(remotes ? { remotes } : {}),
    ...(paths ? { paths } : {})
  }
}
