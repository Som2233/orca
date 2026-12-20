import type { PipelineEntry } from '../../shared/pipeline-library/pipeline-library-types'
import { clearSkillDiscoveryCaches } from '../skills/discovery/skill-discovery-target'
import { PipelineLibraryStore, type PipelineLibraryStoreOptions } from './pipeline-library-store'

export type PipelineLibraryBotSyncHandler = (
  activeEntries: readonly PipelineEntry[]
) => void | Promise<void>

let defaultStore: PipelineLibraryStore | null = null
let registeredBotSyncHandler: PipelineLibraryBotSyncHandler | null = null

export function registerPipelineLibraryBotSyncHandler(
  handler: PipelineLibraryBotSyncHandler | null
): void {
  registeredBotSyncHandler = handler
}

export function createPipelineLibraryService(
  options: PipelineLibraryStoreOptions = {}
): PipelineLibraryStore {
  const customHook = options.onActiveLibraryMutated
  return new PipelineLibraryStore({
    ...options,
    onActiveLibraryMutated: async (activeEntries) => {
      if (customHook) {
        await customHook(activeEntries)
      } else if (registeredBotSyncHandler) {
        await registeredBotSyncHandler(activeEntries)
      }
      clearSkillDiscoveryCaches()
    }
  })
}

export function getDefaultPipelineLibraryService(): PipelineLibraryStore {
  if (!defaultStore) {
    defaultStore = createPipelineLibraryService()
  }
  return defaultStore
}
