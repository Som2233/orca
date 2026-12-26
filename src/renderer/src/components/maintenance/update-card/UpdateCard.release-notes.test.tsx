// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { useAppStore } from '../../../store/index'
import { UpdateCard } from './UpdateCard'

const initialState = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

function seedUpdateStatus(status: UpdateStatus): void {
  useAppStore.setState({
    updateCardCollapsed: false,
    dismissedUpdateVersion: null,
    updateReassuranceSeen: true
  })
  useAppStore.getState().setUpdateStatus(status)
}

describe('UpdateCard releaseNotes rendering', () => {
  it('renders multiline releaseNotes in available, downloading, and downloaded states', () => {
    const notes = '## 更新内容\n\n- 新增发布说明显示\n  - 支持多行文本与滚动查看'
    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.1',
      changelog: null,
      releaseNotes: notes
    })

    const { rerender } = render(<UpdateCard />)
    const region = screen.getByRole('region', { name: 'Release notes' })
    expect(region.textContent).toBe(notes)

    useAppStore.getState().setUpdateStatus({
      state: 'downloading',
      version: '1.4.315-custom.1',
      percent: 45
    })
    rerender(<UpdateCard />)
    expect(screen.getByRole('region', { name: 'Release notes' }).textContent).toBe(notes)

    useAppStore.getState().setUpdateStatus({
      state: 'downloaded',
      version: '1.4.315-custom.1'
    })
    rerender(<UpdateCard />)
    expect(screen.getByRole('region', { name: 'Release notes' }).textContent).toBe(notes)
  })

  it('binds cached releaseNotes to the target version so earlier notes never bleed onto a newer version', () => {
    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.1',
      changelog: null,
      releaseNotes: 'Notes for custom.1'
    })

    const { rerender } = render(<UpdateCard />)
    expect(screen.getByRole('region', { name: 'Release notes' }).textContent).toBe(
      'Notes for custom.1'
    )

    useAppStore.getState().setUpdateStatus({
      state: 'downloading',
      version: '1.4.315-custom.2',
      percent: 20
    })
    rerender(<UpdateCard />)
    expect(screen.queryByRole('region', { name: 'Release notes' })).toBeNull()
    expect(useAppStore.getState().updateReleaseNotes).toBeNull()

    useAppStore.getState().setUpdateStatus({
      state: 'downloading',
      version: '1.4.315-custom.2',
      percent: 60,
      releaseNotes: 'Notes for custom.2'
    })
    rerender(<UpdateCard />)
    expect(screen.getByRole('region', { name: 'Release notes' }).textContent).toBe(
      'Notes for custom.2'
    )

    useAppStore.getState().setUpdateStatus({
      state: 'downloaded',
      version: '1.4.315-custom.3'
    })
    rerender(<UpdateCard />)
    expect(screen.queryByRole('region', { name: 'Release notes' })).toBeNull()
  })

  it('omits the release notes box cleanly when releaseNotes is absent or empty', () => {
    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.1',
      changelog: null
    })

    const { rerender } = render(<UpdateCard />)
    expect(screen.queryByRole('region', { name: 'Release notes' })).toBeNull()

    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.2',
      changelog: null,
      releaseNotes: '   \n  '
    })
    rerender(<UpdateCard />)
    expect(screen.queryByRole('region', { name: 'Release notes' })).toBeNull()
  })

  it('preserves Markdown angle brackets without double-stripping and never injects raw HTML elements', () => {
    const technicalNotes = 'Use --notes-file <path> with Array<string> when a<b and b>c.'
    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.3',
      changelog: null,
      releaseNotes: technicalNotes
    })

    const { container, rerender } = render(<UpdateCard />)
    expect(screen.getByRole('region', { name: 'Release notes' }).textContent).toBe(technicalNotes)

    // Even if raw HTML text reached the renderer directly, React renders it as harmless text nodes only.
    const rawHtmlPayload = '<script>alert(1)</script><img src="x" onerror="alert(2)">Safe text'
    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.4',
      changelog: null,
      releaseNotes: rawHtmlPayload
    })
    rerender(<UpdateCard />)

    expect(screen.getByRole('region', { name: 'Release notes' }).textContent).toBe(rawHtmlPayload)
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })
})
