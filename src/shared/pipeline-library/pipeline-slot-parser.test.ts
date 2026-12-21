import { describe, expect, it } from 'vitest'
import {
  convertSelectionToParameterSlot,
  extractPipelineParameterSlots
} from './pipeline-slot-parser'
import {
  detectLocalAbsolutePaths,
  parsePipelineSopSteps,
  sanitizeLocalAbsolutePaths
} from './pipeline-path-sanitizer'
import {
  estimatePipelineIndexTokens,
  parsePipelineSkillMarkdown,
  serializePipelineSkillMarkdown
} from './pipeline-frontmatter'
import {
  MissingPipelineParametersError,
  renderPipelineLaunchPrompt
} from './pipeline-launch-prompt'
import { assertSafePipelineSlug, normalizePipelineSlug } from './pipeline-slug'

describe('pipeline slot parser & local path sanitization', () => {
  it('extracts [param] and {{param}} slots while ignoring links, checkboxes, escapes, and code indexing', () => {
    const markdown = [
      '## Step 1: Review',
      '- [ ] Check [release notes](https://example.com/notes)',
      '- [x] Open [guide][ref_doc] and ![diagram](https://example.com/a.png)',
      '- Inspect [target_repo] on branch {{release_branch}} and tag [release_tag].',
      '- Literal \\[escaped_slot] should be ignored.',
      '',
      '```ts[meta]',
      'const value = items[index] + matrix[i]',
      'const cmd = "git checkout [target_branch]"',
      '```',
      '',
      '[ref_doc]: https://example.com/guide'
    ].join('\n')

    const slots = extractPipelineParameterSlots(markdown, [
      {
        name: 'release_branch',
        required: false,
        defaultValue: 'main',
        description: 'Branch to publish'
      }
    ])

    expect(slots).toEqual([
      { name: 'target_repo', required: true },
      {
        name: 'release_branch',
        required: false,
        defaultValue: 'main',
        description: 'Branch to publish'
      },
      { name: 'release_tag', required: true },
      { name: 'target_branch', required: true }
    ])
  })

  it('detects and sanitizes synthetic Unix and Windows local paths into reusable [target_path] slots', () => {
    const markdown = [
      '1. Inspect /Users/example-user/workspace/demo and compare with C:\\Users\\example-user\\projects\\demo.',
      '2. Re-run tests inside /Users/example-user/workspace/demo and export to /home/example-user/out.',
      '3. Keep docs URL https://example.com/Users/public/guide untouched.'
    ].join('\n')

    const detected = detectLocalAbsolutePaths(markdown)
    expect(detected.map((item) => item.rawPath)).toEqual([
      '/Users/example-user/workspace/demo',
      'C:\\Users\\example-user\\projects\\demo',
      '/Users/example-user/workspace/demo',
      '/home/example-user/out'
    ])
    expect(detected.map((item) => item.suggestedSlot)).toEqual([
      'target_path',
      'target_path_2',
      'target_path',
      'target_path_3'
    ])

    const sanitized = sanitizeLocalAbsolutePaths(markdown)
    expect(sanitized.markdown).toContain('Inspect [target_path] and compare with [target_path_2].')
    expect(sanitized.markdown).toContain(
      'Re-run tests inside [target_path] and export to [target_path_3].'
    )
    expect(sanitized.markdown).toContain('https://example.com/Users/public/guide')
    expect(sanitized.slots.map((slot) => slot.name)).toEqual([
      'target_path',
      'target_path_2',
      'target_path_3'
    ])
    expect(detectLocalAbsolutePaths(sanitized.markdown)).toEqual([])
  })

  it('excludes https?:// query params and non-file:// Markdown links while detecting quoted paths with spaces/parens, file:// URLs, and Windows UNC paths', () => {
    const markdown = [
      'Check [Docs](/home/overview) and [Guide](/Users/docs/intro).',
      'Query URL: https://example.com/open?path=/Users/example-user/repo&win=C:\\Users\\example-user\\demo',
      'Quoted Unix: cd "/Users/example-user/My Projects (v2)/demo-app"',
      "Quoted Win: 'C:\\Program Files (x86)\\Demo App (2026)\\run.exe'",
      'File link: [Spec](file:///Users/example-user/specs/plan.md)',
      'UNC unquoted: \\\\fileserver\\shared\\reports\\q4.md',
      'UNC quoted: "\\\\fileserver\\team docs\\Q4 (final)\\summary.md"'
    ].join('\n')

    const detected = detectLocalAbsolutePaths(markdown)
    expect(detected.map((item) => item.rawPath)).toEqual([
      '/Users/example-user/My Projects (v2)/demo-app',
      'C:\\Program Files (x86)\\Demo App (2026)\\run.exe',
      'file:///Users/example-user/specs/plan.md',
      '\\\\fileserver\\shared\\reports\\q4.md',
      '\\\\fileserver\\team docs\\Q4 (final)\\summary.md'
    ])

    const sanitized = sanitizeLocalAbsolutePaths(markdown)
    expect(sanitized.markdown).toContain('[Docs](/home/overview)')
    expect(sanitized.markdown).toContain('[Guide](/Users/docs/intro)')
    expect(sanitized.markdown).toContain(
      'https://example.com/open?path=/Users/example-user/repo&win=C:\\Users\\example-user\\demo'
    )
    expect(sanitized.markdown).toContain('cd "[target_path]"')
    expect(sanitized.markdown).toContain("'[target_path_2]'")
    expect(sanitized.markdown).toContain('[Spec]([target_path_3])')
    expect(sanitized.markdown).toContain('UNC unquoted: [target_path_4]')
    expect(sanitized.markdown).toContain('UNC quoted: "[target_path_5]"')
    expect(detectLocalAbsolutePaths(sanitized.markdown)).toEqual([])
  })

  it('avoids target_path_N slot collisions against both existingSlots and slots already present in the body', () => {
    const markdown = [
      'Existing body slot: [target_path] and {{target_path_3}}.',
      'New local paths: /Users/example-user/repo-a and /Users/example-user/repo-b.'
    ].join('\n')
    const existingSlots = [
      { name: 'target_path_2', required: true, description: 'Reserved existing slot' }
    ]

    const sanitized = sanitizeLocalAbsolutePaths(markdown, existingSlots)
    expect(sanitized.replacements).toEqual([
      { rawPath: '/Users/example-user/repo-a', slotName: 'target_path_4', count: 1 },
      { rawPath: '/Users/example-user/repo-b', slotName: 'target_path_5', count: 1 }
    ])
    expect(sanitized.markdown).toContain('New local paths: [target_path_4] and [target_path_5].')
  })

  it('converts an editor text selection into a normalized [parameter_slot]', () => {
    const markdown = 'Deploy service payments-api to staging.'
    const start = markdown.indexOf('payments-api')
    const end = start + 'payments-api'.length
    const result = convertSelectionToParameterSlot(markdown, start, end)

    expect(result.slotName).toBe('payments_api')
    expect(result.markdown).toBe('Deploy service [payments_api] to staging.')
  })

  it('parses headings into structured SOP step cards', () => {
    const steps = parsePipelineSopSteps(
      '## Prepare workspace\nCheckout [branch]\n\n## Run suite\nExecute tests'
    )
    expect(steps).toEqual([
      { index: 1, title: 'Prepare workspace', content: 'Checkout [branch]' },
      { index: 2, title: 'Run suite', content: 'Execute tests' }
    ])
  })
})

describe('pipeline frontmatter, token estimation, slug safety, and launch prompt rendering', () => {
  it('round-trips YAML frontmatter metadata and computes deterministic index tokens', () => {
    const serialized = serializePipelineSkillMarkdown({
      name: 'Release Triage',
      description: 'Verify changelog and tag a release candidate',
      scope: 'primary-bot',
      targetBots: [],
      targetProjects: [],
      slots: [
        { name: 'version', required: true, description: 'Semver tag' },
        { name: 'channel', required: false, defaultValue: 'beta' }
      ],
      source: { kind: 'task', refId: 'task-42', title: 'Release v2' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      usageCount: 3,
      lastUsedAt: '2026-01-02T00:00:00.000Z',
      lastStatus: 'succeeded',
      body: '## Cut release\nPublish [version] to {{channel}}.'
    })

    const parsed = parsePipelineSkillMarkdown(serialized, 'release-triage')
    expect(parsed.name).toBe('Release Triage')
    expect(parsed.scope).toBe('primary-bot')
    expect(parsed.usageCount).toBe(3)
    expect(parsed.lastStatus).toBe('succeeded')
    expect(parsed.source).toEqual({ kind: 'task', refId: 'task-42', title: 'Release v2' })
    expect(parsed.slots).toEqual([
      { name: 'version', required: true, description: 'Semver tag' },
      { name: 'channel', required: false, defaultValue: 'beta' }
    ])

    const tokensA = estimatePipelineIndexTokens(parsed.name, parsed.description)
    const tokensB = estimatePipelineIndexTokens(parsed.name, parsed.description)
    expect(tokensA).toBeGreaterThan(0)
    expect(tokensA).toBe(tokensB)
  })

  it('substitutes [slot] and {{slot}} with defaults and rejects missing required slots', () => {
    const entry = {
      slug: 'deploy-check',
      name: 'Deploy Check',
      description: 'Validate service deployment',
      slots: [
        { name: 'service_name', required: true },
        { name: 'env', required: false, defaultValue: 'staging' }
      ],
      body: 'Check [service_name] health in {{env}} and keep [docs](https://example.com).'
    }

    expect(() => renderPipelineLaunchPrompt(entry, {})).toThrow(MissingPipelineParametersError)

    const rendered = renderPipelineLaunchPrompt(entry, { service_name: 'billing-$1' })
    expect(rendered.resolvedValues).toEqual({ service_name: 'billing-$1', env: 'staging' })
    expect(rendered.usedDefaults).toEqual(['env'])
    expect(rendered.prompt).toContain('# Pipeline: Deploy Check')
    expect(rendered.prompt).toContain(
      'Check billing-$1 health in staging and keep [docs](https://example.com).'
    )
  })

  it('guards against path traversal and invalid slugs', () => {
    expect(normalizePipelineSlug('Release Checklist v1!')).toBe('release-checklist-v1')
    expect(assertSafePipelineSlug('release-checklist')).toBe('release-checklist')
    expect(() => assertSafePipelineSlug('../escape')).toThrow()
    expect(() => assertSafePipelineSlug('foo/bar')).toThrow()
    expect(() => assertSafePipelineSlug('.hidden')).toThrow()
    expect(() => assertSafePipelineSlug('con')).toThrow()
  })
})
