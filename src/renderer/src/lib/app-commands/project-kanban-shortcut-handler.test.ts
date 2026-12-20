// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { findKeybindingConflicts } from '../../../../shared/keybindings/formatting'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import {
  createProjectKanbanShortcutHandler,
  isProjectKanbanShortcutBlockedTarget,
  shouldRunProjectKanbanShortcut
} from './project-kanban-shortcut-handler'

describe('view.kanban shortcut guards and single badge mount invariant', () => {
  it('registers Alt+Shift+B with zero default conflicts on macOS, Linux, and Windows', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['view.kanban'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
      expect(
        keybindingMatchesAction(
          'view.kanban',
          { key: 'B', code: 'KeyB', altKey: true, shiftKey: true },
          platform
        )
      ).toBe(true)
    }
  })

  it('blocks defaultPrevented, IME composition, repeat, terminal context, and editable/xterm targets', () => {
    const div = document.createElement('div')
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const xtermContainer = document.createElement('div')
    xtermContainer.className = 'xterm'
    const xtermChild = document.createElement('span')
    xtermContainer.appendChild(xtermChild)
    const xtermTextarea = document.createElement('textarea')
    xtermTextarea.className = 'xterm-helper-textarea'

    expect(isProjectKanbanShortcutBlockedTarget(div)).toBe(false)
    expect(isProjectKanbanShortcutBlockedTarget(input)).toBe(true)
    expect(isProjectKanbanShortcutBlockedTarget(textarea)).toBe(true)
    expect(isProjectKanbanShortcutBlockedTarget(select)).toBe(true)
    expect(isProjectKanbanShortcutBlockedTarget(editable)).toBe(true)
    expect(isProjectKanbanShortcutBlockedTarget(xtermChild)).toBe(true)
    expect(isProjectKanbanShortcutBlockedTarget(xtermTextarea)).toBe(true)

    expect(
      shouldRunProjectKanbanShortcut(
        { defaultPrevented: true, isComposing: false, target: div },
        'app'
      )
    ).toBe(false)
    expect(
      shouldRunProjectKanbanShortcut(
        { defaultPrevented: false, isComposing: true, target: div },
        'app'
      )
    ).toBe(false)
    expect(
      shouldRunProjectKanbanShortcut(
        { defaultPrevented: false, isComposing: false, repeat: true, target: div },
        'app'
      )
    ).toBe(false)
    expect(
      shouldRunProjectKanbanShortcut(
        { defaultPrevented: false, isComposing: false, target: div },
        'terminal'
      )
    ).toBe(false)

    const claim = vi.fn(() => true)
    const blockedHandler = createProjectKanbanShortcutHandler(
      {
        defaultPrevented: false,
        isComposing: false,
        target: input,
        preventDefault: vi.fn()
      },
      'app',
      claim
    )
    expect(blockedHandler()).toBe(false)
    expect(claim).not.toHaveBeenCalled()

    const allowedHandler = createProjectKanbanShortcutHandler(
      {
        defaultPrevented: false,
        isComposing: false,
        target: div,
        preventDefault: vi.fn()
      },
      'app',
      claim
    )
    expect(allowedHandler()).toBe(true)
    expect(claim).toHaveBeenCalledTimes(1)
  })

  it('mounts KanbanHeaderLiveBadge only in TitlebarMainStrip and never in NativeChatPaneHeader', () => {
    const titlebarSrc = fs.readFileSync(
      path.resolve(__dirname, '../../app-shell/chrome/TitlebarMainStrip.tsx'),
      'utf8'
    )
    const chatHeaderSrc = fs.readFileSync(
      path.resolve(__dirname, '../../components/native-chat/pane/actions/NativeChatPaneHeader.tsx'),
      'utf8'
    )
    const badgeSrc = fs.readFileSync(
      path.resolve(__dirname, '../../components/project-kanban/KanbanHeaderLiveBadge.tsx'),
      'utf8'
    )

    expect(titlebarSrc).toContain('<KanbanHeaderLiveBadge />')
    expect(chatHeaderSrc).not.toContain('KanbanHeaderLiveBadge')
    expect(badgeSrc).not.toContain("addEventListener('keydown'")
  })
})
