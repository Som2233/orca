import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'
import { PipelineLibraryStore, type PipelineLibraryStoreOptions } from './pipeline-library-store'

let defaultStore: PipelineLibraryStore | null = null

export function createPipelineLibraryService(
  options: PipelineLibraryStoreOptions = {}
): PipelineLibraryStore {
  return new PipelineLibraryStore({
    onActiveLibraryMutated: () => clearSkillDiscoveryCaches(),
    ...options
  })
}

export function getDefaultPipelineLibraryService(): PipelineLibraryStore {
  if (!defaultStore) {
    defaultStore = createPipelineLibraryService()
  }
  return defaultStore
}
