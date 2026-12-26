import { describe, expect, it } from 'vitest'
import {
  isNativeChatDirectiveLine,
  isPendingNativeChatVisualDirectiveTail,
  withoutNativeChatVisualDirectiveLines,
  withoutPendingNativeChatVisualDirectiveTail
} from '../visuals/native-chat-visual-directive'
import {
  isDeliverableArtifactHref,
  isSafeDeliverableArtifactPath,
  parseDeliverableArtifactHref,
  parseNativeChatDeliverableArtifactDirectiveLine
} from './native-chat-deliverable-artifact-directive'

describe('deliverable artifact path validation', () => {
  it('accepts root scratch files and single-level deliverables/<basename> files with allowed extensions', () => {
    expect(isSafeDeliverableArtifactPath('report.md')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/report.md')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/Architecture Spec.MARKDOWN')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/summary_2026-01.pdf')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/metrics.csv')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/config.yml')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/diagram.svg')).toBe(true)
    expect(isSafeDeliverableArtifactPath('deliverables/分析报告.md')).toBe(true)
  })

  it('rejects traversal, absolute/UNC/drive paths, backslashes, nested directories, reserved names, controls, and invalid extensions', () => {
    const rejected = [
      '',
      '.',
      '..',
      '../report.md',
      'deliverables/../report.md',
      'deliverables/sub/report.md',
      'other/report.md',
      '/etc/passwd',
      '/report.md',
      'C:/report.md',
      'C:report.md',
      '\\\\server\\share\\report.md',
      '//server/share/report.md',
      'deliverables\\report.md',
      'CON.md',
      'deliverables/nul.txt',
      'deliverables/COM1.json',
      'deliverables/LPT9.yaml',
      'deliverables/PRN.report.md',
      'deliverables/aux.csv',
      'CON .md',
      'deliverables/NUL  .txt',
      'deliverables/AUX .foo.md',
      'deliverables/CLOCK$.md',
      'deliverables/report.md.',
      'deliverables/report.md ',
      'deliverables/.hidden.md',
      'deliverables/bad\u0000name.md',
      'deliverables/bad\u202ename.md',
      'deliverables/bad\uff0fname.md',
      'deliverables/script.sh',
      'deliverables/binary.exe'
    ]
    for (const candidate of rejected) {
      expect(isSafeDeliverableArtifactPath(candidate), candidate).toBe(false)
    }
  })
})

describe('artifact: inline link parsing', () => {
  it('parses valid deliverable hrefs including percent-encoded spaces', () => {
    expect(isDeliverableArtifactHref('artifact:deliverables/report.md')).toBe(true)
    expect(parseDeliverableArtifactHref('artifact:deliverables/report.md')).toBe(
      'deliverables/report.md'
    )
    expect(parseDeliverableArtifactHref('ARTIFACT:deliverables/My%20Report.md')).toBe(
      'deliverables/My Report.md'
    )
  })

  it('rejects unsafe artifact: targets and malformed encodings', () => {
    const unsafe = [
      'artifact:',
      'artifact:../secret.md',
      'artifact:deliverables/%2e%2e/secret.md',
      'artifact:deliverables%2fsub%2freport.md',
      'artifact:deliverables%5creport.md',
      'artifact:deliverables/report.md?x=1',
      'artifact:deliverables/report.md#top',
      'artifact:CON.md',
      'artifact:javascript:alert(1)',
      'artifact:%E0%A4%A'
    ]
    for (const href of unsafe) {
      expect(parseDeliverableArtifactHref(href), href).toBeNull()
    }
  })
})

describe('::orca-artifact directive parsing, streaming tail, and plain-text stripping', () => {
  it('parses valid ::orca-artifact directives and enforces attribute length caps', () => {
    const line =
      '  ::orca-artifact{file="deliverables/report.md" title="Feasibility Report" summary="Architecture coupling and cost" source="Research Bot"}'
    expect(parseNativeChatDeliverableArtifactDirectiveLine(line)).toEqual({
      file: 'deliverables/report.md',
      title: 'Feasibility Report',
      summary: 'Architecture coupling and cost',
      source: 'Research Bot'
    })
    expect(isNativeChatDirectiveLine(line)).toBe(true)

    const tooLongTitle = `::orca-artifact{file="deliverables/report.md" title="${'a'.repeat(121)}"}`
    expect(parseNativeChatDeliverableArtifactDirectiveLine(tooLongTitle)).toBeNull()

    const tooLongSummary = `::orca-artifact{file="deliverables/report.md" summary="${'b'.repeat(241)}"}`
    expect(parseNativeChatDeliverableArtifactDirectiveLine(tooLongSummary)).toBeNull()

    const tooLongSource = `::orca-artifact{file="deliverables/report.md" source="${'c'.repeat(61)}"}`
    expect(parseNativeChatDeliverableArtifactDirectiveLine(tooLongSource)).toBeNull()

    // Reject Unicode Bidi spoofing control chars in metadata attributes.
    expect(
      parseNativeChatDeliverableArtifactDirectiveLine(
        '::orca-artifact{file="deliverables/report.md" title="Safe \u202eSpoof"}'
      )
    ).toBeNull()
    expect(
      parseNativeChatDeliverableArtifactDirectiveLine(
        '::orca-artifact{file="deliverables/report.md" summary="Check \u2066override"}'
      )
    ).toBeNull()
    expect(
      parseNativeChatDeliverableArtifactDirectiveLine(
        '::orca-artifact{file="deliverables/report.md" source="Bot\u200fName"}'
      )
    ).toBeNull()
  })

  it('holds incomplete ::orca-artifact tails while streaming to prevent syntax flicker', () => {
    expect(isPendingNativeChatVisualDirectiveTail('::orca-art')).toBe(true)
    expect(isPendingNativeChatVisualDirectiveTail('::orca-artifact{file="deliverables/rep')).toBe(
      true
    )
    expect(
      withoutPendingNativeChatVisualDirectiveTail(
        'Summary complete.\n::orca-artifact{file="deliverables/report.md" title="Draft'
      )
    ).toBe('Summary complete.\n')
  })

  it('strips ::orca-artifact lines from plain text while preserving fenced code and existing directives', () => {
    const input = [
      'Here is the summary.',
      '',
      '::orca-artifact{file="deliverables/report.md" title="Report"}',
      '',
      '```text',
      '::orca-artifact{file="deliverables/example.md" title="Kept in code"}',
      '```',
      '',
      '::orca-visual{file="chart.html" title="Chart"}'
    ].join('\n')

    expect(withoutNativeChatVisualDirectiveLines(input)).toBe(
      [
        'Here is the summary.',
        '',
        '```text',
        '::orca-artifact{file="deliverables/example.md" title="Kept in code"}',
        '```'
      ].join('\n')
    )
  })

  it('strips inline artifact: protocol to plain labels while preserving inline code spans, invalid artifact links, and web URLs', () => {
    const input = [
      'Read [Feasibility Report](artifact:deliverables/report.md) and [Docs](https://example.com/docs).',
      'Literal code `[Keep Me](artifact:deliverables/report.md)` stays verbatim, and invalid [Bad](artifact:../secret.md) stays untouched.'
    ].join('\n')

    expect(withoutNativeChatVisualDirectiveLines(input)).toBe(
      [
        'Read Feasibility Report and [Docs](https://example.com/docs).',
        'Literal code `[Keep Me](artifact:deliverables/report.md)` stays verbatim, and invalid [Bad](artifact:../secret.md) stays untouched.'
      ].join('\n')
    )
  })
})
