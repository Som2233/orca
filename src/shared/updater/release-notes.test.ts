import { describe, expect, it } from 'vitest'
import { normalizeReleaseNotes } from './release-notes'

describe('normalizeReleaseNotes', () => {
  it('returns null for null, undefined, empty, whitespace-only, or unsupported values', () => {
    expect(normalizeReleaseNotes(null)).toBeNull()
    expect(normalizeReleaseNotes(undefined)).toBeNull()
    expect(normalizeReleaseNotes('')).toBeNull()
    expect(normalizeReleaseNotes('   \r\n\t\n  ')).toBeNull()
    expect(normalizeReleaseNotes(123)).toBeNull()
    expect(normalizeReleaseNotes({})).toBeNull()
    expect(normalizeReleaseNotes([])).toBeNull()
    expect(normalizeReleaseNotes([{ version: '1.0.0', note: null }])).toBeNull()
    expect(normalizeReleaseNotes([{ version: '1.0.0', note: '   ' }])).toBeNull()
  })

  it('preserves multiline Markdown and Chinese release notes cleanly', () => {
    const raw = [
      '',
      '\r\n## 更新内容',
      '',
      '- 新增自动更新发布说明展示',
      '  - 支持多行缩进子项与 **Markdown** 文本',
      '- 修复 Windows 安装包校验问题：详见 https://github.com/Som2233/orca/releases',
      '',
      '  '
    ].join('\r\n')

    expect(normalizeReleaseNotes(raw)).toBe(
      [
        '## 更新内容',
        '',
        '- 新增自动更新发布说明展示',
        '  - 支持多行缩进子项与 **Markdown** 文本',
        '- 修复 Windows 安装包校验问题：详见 https://github.com/Som2233/orca/releases'
      ].join('\n')
    )
  })

  it('formats ReleaseNoteInfo arrays and skips blank entries', () => {
    const normalized = normalizeReleaseNotes([
      { version: '1.4.315-custom.2', note: '- Improved auto-update UI' },
      { version: '1.4.315-custom.1', note: null },
      { version: null, note: '- General stability fix' }
    ])

    expect(normalized).toBe(
      ['1.4.315-custom.2', '- Improved auto-update UI', '', '- General stability fix'].join('\n')
    )
  })

  it('converts GitHub HTML release notes into readable plain text', () => {
    const html = [
      '<h2>What&#39;s Changed</h2>',
      '<ul>',
      '  <li>Fix crash &amp; improve startup</li>',
      '  <li>Add <strong>release notes</strong> view</li>',
      '</ul>',
      '<p>See <a href="https://example.com/release">v1.4.315-custom.1</a></p>'
    ].join('\n')

    expect(normalizeReleaseNotes(html)).toBe(
      [
        "What's Changed",
        '',
        '- Fix crash & improve startup',
        '- Add release notes view',
        '',
        'See v1.4.315-custom.1'
      ].join('\n')
    )
  })

  it('neutralizes XSS payloads including script, img onerror, svg, iframe, and nested tags', () => {
    expect(normalizeReleaseNotes('<script>alert(1)</script>')).toBeNull()
    expect(normalizeReleaseNotes('<scr<script>ipt>alert(1)</script>')).toBeNull()
    expect(normalizeReleaseNotes('<img src="x" onerror="alert(1)">')).toBeNull()
    expect(normalizeReleaseNotes('<img/onerror=alert(1)>')).toBeNull()
    expect(
      normalizeReleaseNotes('<svg onload="alert(1)"><script>alert(2)</script></svg>')
    ).toBeNull()
    expect(normalizeReleaseNotes('<iframe src="javascript:alert(1)"></iframe>')).toBeNull()
    expect(normalizeReleaseNotes('<img onerror=alert(1)')).toBeNull()

    const mixed =
      '<script>alert(1)</script><img src=x onerror="alert(2)"><p>Safe update line</p><style>body{display:none}</style>'
    const result = normalizeReleaseNotes(mixed)
    expect(result).toBe('Safe update line')
    expect(result).not.toContain('<script')
    expect(result).not.toContain('alert(')
    expect(result).not.toContain('onerror')
  })
})
