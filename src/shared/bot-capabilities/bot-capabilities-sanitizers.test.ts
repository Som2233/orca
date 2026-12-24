import { describe, expect, it } from 'vitest'
import {
  clampSkillSummaryText,
  isPathEqualOrUnder,
  isValidCliCommandName,
  isValidCliVersionArgs,
  isValidSkillSummaryKey,
  isValidSkillSummaryText,
  isValidVaultSkillId,
  normalizePathForSkillDedup,
  parseSkillFrontmatterCliHints,
  resolveSkillSummary,
  sanitizeCliVersionOutput,
  sanitizeMcpDetail,
  sanitizeSkillSummaryKey,
  sanitizeSkillSummaryText
} from './bot-capabilities-sanitizers'

describe('bot-capabilities sanitizers & validators', () => {
  it('redacts sensitive URL query parameters, embedded credentials, CLI flags, headers, and env vars', () => {
    expect(
      sanitizeMcpDetail(
        'https://user:superpass@mcp.example.com/sse?token=abc123&api_key=k999&mode=read&access_token=tok_xyz&secret=s1&key=rawkey'
      )
    ).toBe(
      'https://[redacted]@mcp.example.com/sse?token=[redacted]&api_key=[redacted]&mode=read&access_token=[redacted]&secret=[redacted]&key=[redacted]'
    )

    expect(
      sanitizeMcpDetail(
        'node server.js --token secret123 --api-key=k_abc --password "my pass" --port 3000 -H "Authorization: Bearer eyJ123.abc"'
      )
    ).toBe(
      'node server.js --token [redacted] --api-key=[redacted] --password [redacted] --port 3000 -H "Authorization: [redacted]"'
    )

    expect(
      sanitizeMcpDetail('GITHUB_TOKEN=ghp_12345 NODE_ENV=production API_KEY=xyz999 npx mcp-tool')
    ).toBe('GITHUB_TOKEN=[redacted] NODE_ENV=production API_KEY=[redacted] npx mcp-tool')
  })

  it('preserves safe URLs and command arguments without false redaction', () => {
    expect(sanitizeMcpDetail('https://mcp.example.com/v1/mcp?workspace=core')).toBe(
      'https://mcp.example.com/v1/mcp?workspace=core'
    )
    expect(sanitizeMcpDetail('npx -y @example/mcp-server --stdio')).toBe(
      'npx -y @example/mcp-server --stdio'
    )
  })

  it('sanitizes ANSI escapes, redacts secrets, and truncates CLI version output to one line', () => {
    const raw = '\u001b[32mgit version 2.47.1 --token=leak123\u001b[0m\nsecond line ignored'
    expect(sanitizeCliVersionOutput(raw)).toBe('git version 2.47.1 --token=[redacted]')

    const longLine = `node ${'v'.repeat(200)}`
    const truncated = sanitizeCliVersionOutput(longLine, 40)
    expect(truncated?.length).toBe(40)
    expect(truncated?.endsWith('…')).toBe(true)
  })

  it('validates CLI command names and vault skill IDs strictly', () => {
    expect(isValidCliCommandName('git')).toBe(true)
    expect(isValidCliCommandName('gh')).toBe(true)
    expect(isValidCliCommandName('node_20.1-lts')).toBe(true)
    expect(isValidCliCommandName('../git')).toBe(false)
    expect(isValidCliCommandName('git;rm')).toBe(false)
    expect(isValidCliCommandName('-rf')).toBe(false)
    expect(isValidCliCommandName('git status')).toBe(false)

    expect(isValidVaultSkillId('code-review')).toBe(true)
    expect(isValidVaultSkillId('git_flow.v1')).toBe(true)
    expect(isValidVaultSkillId('../escape')).toBe(false)
    expect(isValidVaultSkillId('a/b')).toBe(false)
    expect(isValidVaultSkillId('a\\b')).toBe(false)
    expect(isValidVaultSkillId('.hidden')).toBe(false)
    expect(isValidVaultSkillId('CON')).toBe(false)
    expect(isValidVaultSkillId('nul.txt')).toBe(false)
    expect(isValidVaultSkillId('trailing.')).toBe(false)
  })

  it('rejects execution-style flags and >4 args in versionArgs', () => {
    expect(isValidCliVersionArgs(['--version'])).toBe(true)
    expect(isValidCliVersionArgs(['version', '--short'])).toBe(true)
    expect(isValidCliVersionArgs(['-v', '-a', '-b', '-d'])).toBe(true)
    expect(isValidCliVersionArgs([])).toBe(false)
    expect(isValidCliVersionArgs(['-a', '-b', '-d', '-f', '-g'])).toBe(false)
    for (const bad of [
      ['-e', 'console.log(1)'],
      ['-e=1'],
      ['--eval', '1+1'],
      ['--eval=1+1'],
      ['-c', 'id'],
      ['-c=id'],
      ['--command', 'whoami'],
      ['--command=whoami']
    ]) {
      expect(isValidCliVersionArgs(bad)).toBe(false)
    }
  })

  it('parses only safe CLI command hints from SKILL.md frontmatter', () => {
    const markdown = [
      '---',
      'name: release-helper',
      'description: Release checklist',
      'cli: git, gh',
      'requires_cli:',
      '  - node',
      '  - jq',
      '  - "git; rm -rf /"',
      '  - "$(whoami)"',
      '  - "../evil"',
      '  - -v',
      '---',
      '# Body'
    ].join('\n')

    expect(parseSkillFrontmatterCliHints(markdown)).toEqual(['git', 'gh', 'node', 'jq'])
  })

  it('normalizes Windows extended-length and mixed-case paths for dedup', () => {
    expect(normalizePathForSkillDedup('\\\\?\\C:\\Bots\\Alpha\\.agents\\skills\\', 'win32')).toBe(
      'c:/bots/alpha/.agents/skills'
    )
    expect(
      isPathEqualOrUnder(
        '\\\\?\\C:\\Bots\\Alpha\\.AGENTS\\Skills\\review',
        'C:/bots/alpha/.agents/skills',
        'win32'
      )
    ).toBe(true)
    expect(isPathEqualOrUnder('/srv/Bots/Alpha', '/srv/bots/alpha', 'linux')).toBe(false)
  })

  it('sanitizes skill summary keys and text and resolves id-first with name fallback', () => {
    expect(sanitizeSkillSummaryKey('  Code-Review  ')).toBe('code-review')
    expect(isValidSkillSummaryKey('own:code-review')).toBe(true)
    expect(isValidSkillSummaryKey('   ')).toBe(false)
    expect(isValidSkillSummaryKey('bad\nkey')).toBe(false)
    expect(isValidSkillSummaryKey('a'.repeat(513))).toBe(false)
    expect(() => sanitizeSkillSummaryKey('')).toThrow(/empty/)
    expect(() => sanitizeSkillSummaryKey('a\u0000b')).toThrow(/control/)

    expect(sanitizeSkillSummaryText('  Line one\r\nLine two\nLine three  ')).toBe(
      'Line one Line two Line three'
    )
    expect(isValidSkillSummaryText('x'.repeat(200))).toBe(true)
    expect(isValidSkillSummaryText('x'.repeat(201))).toBe(false)
    expect(() => sanitizeSkillSummaryText('   \r\n  ')).toThrow(/empty/)
    expect(() => sanitizeSkillSummaryText('x'.repeat(201))).toThrow(/200/)

    expect(clampSkillSummaryText(`  ${'a'.repeat(220)}\r\nmore  `)).toBe('a'.repeat(200))
    expect(clampSkillSummaryText('   ')).toBeNull()

    const summaries = {
      'code-review': 'Name fallback summary',
      'own:code-review': 'Exact ID summary'
    }
    expect(resolveSkillSummary(summaries, { id: 'OWN:Code-Review', name: 'code-review' })).toEqual({
      shortDescription: 'Exact ID summary',
      matchedSummaryKey: 'own:code-review'
    })
    expect(
      resolveSkillSummary(summaries, { id: 'passive:/global/code-review', name: 'Code-Review' })
    ).toEqual({
      shortDescription: 'Name fallback summary',
      matchedSummaryKey: 'code-review'
    })
    expect(resolveSkillSummary(summaries, { id: 'own:other', name: 'other' })).toEqual({})
  })

  it('rejects prototype-pollution keys and clamps emoji summaries by code point without broken surrogates', () => {
    for (const reserved of [
      '__proto__',
      'constructor',
      'prototype',
      '  __PROTO__  ',
      'Constructor'
    ]) {
      expect(isValidSkillSummaryKey(reserved)).toBe(false)
      expect(() => sanitizeSkillSummaryKey(reserved)).toThrow(/reserved/)
    }

    const polluted = JSON.parse('{"__proto__":"evil","constructor":"evil","prototype":"evil"}')
    expect(resolveSkillSummary(polluted, { id: '__proto__', name: 'constructor' })).toEqual({})

    // 199 ASCII chars + 1 surrogate-pair emoji = 200 code points (201 UTF-16 code units)
    const boundaryWithEmoji = `${'a'.repeat(199)}🚀`
    expect(isValidSkillSummaryText(boundaryWithEmoji)).toBe(true)
    expect(sanitizeSkillSummaryText(boundaryWithEmoji)).toBe(boundaryWithEmoji)
    expect(() => sanitizeSkillSummaryText(`${boundaryWithEmoji}x`)).toThrow(/200/)

    const clamped = clampSkillSummaryText(`${boundaryWithEmoji}extra-tail`)
    expect(clamped).toBe(boundaryWithEmoji)
    expect(Array.from(clamped ?? '').length).toBe(200)
    // Verify no lone surrogate was introduced at the end
    expect(clamped?.endsWith('🚀')).toBe(true)
  })
})
