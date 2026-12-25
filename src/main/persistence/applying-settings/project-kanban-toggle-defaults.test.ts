import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { isProjectKanbanEnabled } from '../../../shared/settings/project-kanban-setting'
import {
  closeTestStores,
  createStore,
  testState,
  writePersistedStateJson
} from '../persistence-test-harness'
import { getDataFile, initDataPath } from '../loading-store/user-data-path'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-kanban-toggle-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

describe('experimentalProjectKanban defaults, legacy persistence, and activeView guard', () => {
  it('defaults to false in fresh default settings and brand-new stores', async () => {
    const defaults = getDefaultSettings('/fixture-home')
    expect(defaults.experimentalProjectKanban).toBe(false)
    expect(isProjectKanbanEnabled(defaults)).toBe(false)
    expect(isProjectKanbanEnabled(undefined)).toBe(false)
    expect(isProjectKanbanEnabled({})).toBe(false)

    const store = await createStore()
    expect(store.getSettings().experimentalProjectKanban).toBe(false)
    expect(isProjectKanbanEnabled(store.getSettings())).toBe(false)
  })

  it('defaults to false for legacy/partial persisted configs missing the key and sanitizes persisted kanban activeView', async () => {
    initDataPath()
    writePersistedStateJson(
      getDataFile(),
      JSON.stringify({
        settings: { theme: 'dark' },
        ui: { activeView: 'kanban' }
      })
    )

    const store = await createStore()
    expect(store.getSettings().experimentalProjectKanban).toBe(false)
    expect(store.getUI().activeView).toBe('terminal')
  })

  it('normalizes truthy non-boolean values to false and persists explicit true/false across restarts', async () => {
    initDataPath()
    writePersistedStateJson(
      getDataFile(),
      JSON.stringify({
        settings: { theme: 'dark', experimentalProjectKanban: 'yes' },
        ui: { activeView: 'kanban' }
      })
    )

    const legacyStore = await createStore()
    expect(legacyStore.getSettings().experimentalProjectKanban).toBe(false)
    expect(legacyStore.getUI().activeView).toBe('terminal')

    legacyStore.updateSettings({ experimentalProjectKanban: true })
    legacyStore.updateUI({ activeView: 'kanban' })
    await legacyStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const enabledStore = await createStore()
    expect(enabledStore.getSettings().experimentalProjectKanban).toBe(true)
    expect(enabledStore.getUI().activeView).toBe('kanban')

    enabledStore.updateSettings({ experimentalProjectKanban: false })
    await enabledStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const disabledStore = await createStore()
    expect(disabledStore.getSettings().experimentalProjectKanban).toBe(false)
    expect(disabledStore.getUI().activeView).toBe('terminal')
  })
})
