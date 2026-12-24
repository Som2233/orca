import { performance } from 'node:perf_hooks'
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

  it('preserves technical Markdown angle brackets while stripping standard HTML tags', () => {
    const markdown = [
      'Use `--notes-file <path>` to pass release notes.',
      'Return type is Array<string> for <skill> and <bot> entries.',
      'Invariant: a<b and b>c holds across versions.'
    ].join('\n')

    expect(normalizeReleaseNotes(markdown)).toBe(markdown)
  })

  it('is idempotent across mixed HTML, Markdown angle brackets, and XSS payloads', () => {
    const inputs = [
      'Use `--notes-file <path>`, Array<string>, <skill>, <bot>, and a<b and b>c.',
      '<h2>What&#39;s Changed</h2><ul><li>Pass --notes-file <path> &amp; check a<b and b>c</li></ul><script>alert(1)</script><img src="x" onerror="alert(2)">',
      '## 更新内容\n\n- 支持 `Array<string>` 与 `<skill>`\n  - 验证 a<b and b>c'
    ]

    for (const input of inputs) {
      const once = normalizeReleaseNotes(input)
      expect(once).not.toBeNull()
      expect(normalizeReleaseNotes(once)).toBe(once)
    }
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
    expect(normalizeReleaseNotes('<scr<script></script>ipt>alert(1)</script>')).toBeNull()
    const nestedUnbalanced = normalizeReleaseNotes('<scr<script>ipt>alert(1)</script>')
    expect(nestedUnbalanced ?? '').not.toContain('script')
    expect(nestedUnbalanced ?? '').not.toContain('alert(')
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

  it('completes in linear time on adversarial 50,000-space and unclosed-tag inputs', () => {
    const payloads = [
      `${' '.repeat(50_000)}<li>item</li>`,
      `\n${' '.repeat(50_000)}<li>item</li>`,
      `<img ${' '.repeat(50_000)}onerror=alert(1)`,
      `<script ${'a'.repeat(50_000)}`,
      `${'<'.repeat(50_000)}tail`
    ]

    const start = performance.now()
    const first = normalizeReleaseNotes(payloads[0])
    const second = normalizeReleaseNotes(payloads[1])
    const third = normalizeReleaseNotes(payloads[2])
    const fourth = normalizeReleaseNotes(payloads[3])
    const fifth = normalizeReleaseNotes(payloads[4])
    const elapsedMs = performance.now() - start

    expect(first).toBe('- item')
    expect(second).toBe('- item')
    expect(third).toBeNull()
    expect(fourth).toBeNull()
    expect(fifth).toHaveLength(20_000)
    expect(fifth?.endsWith('…')).toBe(true)
    expect(elapsedMs).toBeLessThan(200)
  })
})
