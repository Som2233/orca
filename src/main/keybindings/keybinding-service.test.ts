import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'
import { resolveWindowShortcutAction } from '../../shared/keybindings/window-shortcut-policy'
import { KeybindingService } from './keybinding-service'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

describe('KeybindingService dispatch overrides', () => {
  it('keeps a switched-off dashboard chord stored but stops it claiming the key', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let dashboardEnabled = true
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({ experimentalAgentDashboardPopout: dashboardEnabled })
    })
    service.setActionBindings('dashboard.toggle', ['Mod+Alt+Shift+J'])
    const chord = { type: 'keyDown', key: 'j', code: 'KeyJ', meta: true, alt: true, shift: true }

    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toEqual({
      type: 'toggleAgentDashboard'
    })

    dashboardEnabled = false
    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toBeNull()
    expect(service.getSnapshot().overrides['dashboard.toggle']).toEqual(['Mod+Alt+Shift+J'])

    dashboardEnabled = true
    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toEqual({
      type: 'toggleAgentDashboard'
    })
  })

  it('keeps a new profile’s saved board chord stored but lets the key fall through', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let workspaceBoardAvailable: boolean | undefined = false
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({
          experimentalAgentDashboardPopout: true,
          workspaceBoardAvailable
        })
    })
    // A chord synced or restored from a profile that had the board.
    service.setActionBindings('workspace.openBoard', ['Mod+Alt+Shift+B'])
    const chord = { type: 'keyDown', key: 'b', code: 'KeyB', meta: true, alt: true, shift: true }

    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toBeNull()
    expect(service.getSnapshot().overrides['workspace.openBoard']).toEqual(['Mod+Alt+Shift+B'])

    // Existing profiles, and records without the stamp, keep the chord.
    for (const available of [true, undefined]) {
      workspaceBoardAvailable = available
      expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toEqual({
        type: 'openWorkspaceBoard'
      })
    }
  })

  it('masks the dashboard, workspace board, and project kanban independently', () => {
    expect(
      getUnavailableKeybindingActionIds({
        experimentalAgentDashboardPopout: false,
        experimentalProjectKanban: false,
        workspaceBoardAvailable: false
      })
    ).toEqual(['dashboard.toggle', 'workspace.openBoard', 'view.kanban'])
    expect(
      getUnavailableKeybindingActionIds({
        experimentalAgentDashboardPopout: true,
        experimentalProjectKanban: true,
        workspaceBoardAvailable: false
      })
    ).toEqual(['workspace.openBoard'])
    expect(
      getUnavailableKeybindingActionIds({
        experimentalAgentDashboardPopout: true,
        experimentalProjectKanban: true
      })
    ).toEqual([])
    expect(
      getUnavailableKeybindingActionIds({
        experimentalAgentDashboardPopout: true
      })
    ).toEqual(['view.kanban'])
  })

  it('masks view.kanban default and saved chords while experimentalProjectKanban is off and restores them when on', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let kanbanEnabled = false
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({
          experimentalAgentDashboardPopout: true,
          experimentalProjectKanban: kanbanEnabled
        })
    })

    // Default Alt+Shift+B is masked to [] while disabled, even without user overrides.
    expect(service.getOverrides()['view.kanban']).toEqual([])

    kanbanEnabled = true
    expect(service.getOverrides()['view.kanban']).toBeUndefined()

    service.setActionBindings('view.kanban', ['Mod+Alt+Shift+B'])
    expect(service.getOverrides()['view.kanban']).toEqual(['Mod+Alt+Shift+B'])

    kanbanEnabled = false
    expect(service.getOverrides()['view.kanban']).toEqual([])
    expect(service.getSnapshot().overrides['view.kanban']).toEqual(['Mod+Alt+Shift+B'])

    kanbanEnabled = true
    expect(service.getOverrides()['view.kanban']).toEqual(['Mod+Alt+Shift+B'])
  })

  it('ignores disabled view.kanban for write/reload conflicts without erasing persisted view.kanban overrides', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let kanbanEnabled = false
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({
          experimentalAgentDashboardPopout: true,
          experimentalProjectKanban: kanbanEnabled
        })
    })

    // While disabled, binding default Alt+Shift+B to view.tasks succeeds and survives reload.
    expect(() => service.setActionBindings('view.tasks', ['Alt+Shift+B'])).not.toThrow()
    expect(service.getSnapshot().overrides['view.tasks']).toEqual(['Alt+Shift+B'])
    expect(service.getSnapshot().diagnostics).toEqual([])
    const reloaded = service.reload()
    expect(reloaded.overrides['view.tasks']).toEqual(['Alt+Shift+B'])
    expect(reloaded.diagnostics).toEqual([])

    // Persist a custom chord for view.kanban while enabled, then turn OFF and bind that same chord to view.tasks.
    service.setActionBindings('view.tasks', [])
    kanbanEnabled = true
    service.setActionBindings('view.kanban', ['Mod+Alt+Shift+B'])
    expect(() => service.setActionBindings('view.tasks', ['Mod+Alt+Shift+B'])).toThrow(
      /Toggle Project Board/
    )

    kanbanEnabled = false
    expect(() => service.setActionBindings('view.tasks', ['Mod+Alt+Shift+B'])).not.toThrow()
    // Persisted view.kanban override must stay intact on disk and in the snapshot while disabled.
    const readDarwinBindingsOnDisk = (): Record<string, unknown> => {
      const parsed: unknown = JSON.parse(readFileSync(service.getPath(), 'utf8'))
      if (!parsed || typeof parsed !== 'object' || !('platforms' in parsed)) {
        return {}
      }
      const platforms = parsed.platforms
      if (!platforms || typeof platforms !== 'object' || !('darwin' in platforms)) {
        return {}
      }
      return platforms.darwin && typeof platforms.darwin === 'object'
        ? Object.fromEntries(Object.entries(platforms.darwin))
        : {}
    }
    const darwinOnDisk = readDarwinBindingsOnDisk()
    expect(darwinOnDisk['view.kanban']).toEqual(['Mod+Alt+Shift+B'])
    expect(darwinOnDisk['view.tasks']).toEqual(['Mod+Alt+Shift+B'])
    expect(service.getSnapshot().overrides['view.kanban']).toEqual(['Mod+Alt+Shift+B'])
    expect(service.getSnapshot().overrides['view.tasks']).toEqual(['Mod+Alt+Shift+B'])

    // Re-enabling while both actions share the chord on disk resolves deterministically with a diagnostic without mutating disk.
    kanbanEnabled = true
    const conflictReload = service.reload()
    expect(conflictReload.diagnostics.some((d) => d.code === 'conflictingOverrides')).toBe(true)
    expect(readDarwinBindingsOnDisk()['view.kanban']).toEqual(['Mod+Alt+Shift+B'])

    // Clearing the conflicting view.tasks binding restores view.kanban's persisted custom chord cleanly.
    service.setActionBindings('view.tasks', [])
    expect(service.getSnapshot().overrides['view.kanban']).toEqual(['Mod+Alt+Shift+B'])
    expect(service.getOverrides()['view.kanban']).toEqual(['Mod+Alt+Shift+B'])
    expect(() => service.setActionBindings('view.tasks', ['Mod+Alt+Shift+B'])).toThrow(
      /Toggle Project Board/
    )
  })
})
