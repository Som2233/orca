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

  it('renders XSS payloads as harmless plain text without injecting HTML elements', () => {
    seedUpdateStatus({
      state: 'available',
      version: '1.4.315-custom.3',
      changelog: null,
      releaseNotes: '<script>alert(1)</script><img src="x" onerror="alert(2)">Safe update detail'
    })

    const { container } = render(<UpdateCard />)
    const region = screen.getByRole('region', { name: 'Release notes' })
    expect(region.textContent).toBe('Safe update detail')
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })
})
