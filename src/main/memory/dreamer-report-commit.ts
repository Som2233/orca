// Dreamer Step 7 report formatter and optional git batch commit helper (SRC-33).
import { execFile as nodeExecFile } from 'node:child_process'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import type { DreamReport } from '../../shared/memory/three-domain-memory-types'

export function formatDreamReportMarkdown(report: DreamReport): string {
  const scopeCounts = Object.entries(report.stats.byScope)
    .map(([scope, count]) => `${scope}: ${count}`)
    .join(', ')
  const watermarkParts = Object.entries(report.capacityWatermarks.scopes).map(
    ([scope, wm]) => `scopes/${scope}/SCOPE.md ${wm.indexLines}/150 | wiki ${wm.wikiPages}/20`
  )
  watermarkParts.push(`shared/index.md ${report.capacityWatermarks.sharedIndexLines}/30`)
  const lines = [
    `# DreamReport: ${report.batchId} (mode: ${report.mode})`,
    `- Processed: ${report.stats.processed} (${scopeCounts || 'none'}) | Merged: ${report.stats.merged} | Dropped: ${report.stats.dropped}`,
    `- Watermarks: ${watermarkParts.join(' | ')}`
  ]
  if (report.workflowTransitions.length > 0) {
    lines.push('- Workflow Transitions:')
    for (const tr of report.workflowTransitions) {
      lines.push(
        `  - \`${tr.slug}\` (${tr.from} -> ${tr.to}, success=${tr.success}, fail=${tr.fail})`
      )
    }
  }
  if (report.drops.length > 0) {
    lines.push('- Reconciled Drops:')
    for (const drop of report.drops) {
      lines.push(`  - \`${drop.noteFile}\`: ${drop.reason}`)
    }
  }
  if (report.needsYouItems.length > 0) {
    lines.push('- Needs-You (L2):')
    for (const item of report.needsYouItems) {
      lines.push(`  - [${item.kind}] ${item.summary}`)
    }
  }
  return `${lines.join('\n')}\n`
}

async function runGitCommand(cwd: string, args: readonly string[]): Promise<boolean> {
  return new Promise((resolvePromise) => {
    nodeExecFile('git', [...args], { cwd, shell: false, windowsHide: true }, (error) => {
      resolvePromise(!error)
    })
  })
}

export async function tryCommitMemoryBatch(memoryRoot: string, batchId: string): Promise<boolean> {
  const hasGit = await fsp
    .stat(join(memoryRoot, '.git'))
    .then(() => true)
    .catch(() => false)
  if (!hasGit) {
    return false
  }
  const staged = await runGitCommand(memoryRoot, ['add', '-A'])
  if (!staged) {
    return false
  }
  return runGitCommand(memoryRoot, [
    '-c',
    'user.name=Orca Dreamer',
    '-c',
    'user.email=dreamer@orca.local',
    'commit',
    '--no-verify',
    '-m',
    `dream: ${batchId}`
  ])
}
