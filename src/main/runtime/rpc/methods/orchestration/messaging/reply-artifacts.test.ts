import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import {
  extractMarkdownArtifactMetadata,
  formatReplyArtifactManifest,
  readPayloadDeliverableArtifacts,
  rejectUnsupportedReplyArtifacts,
  sanitizeDeliverableFileName,
  stageReplyArtifacts
} from './reply-artifacts'

const createdRoots: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-reply-artifacts-'))
  createdRoots.push(dir)
  return dir
}

afterEach(async () => {
  while (createdRoots.length > 0) {
    const dir = createdRoots.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('reply artifact staging, deduplication, metadata extraction, and wakeup manifest', () => {
  it('extracts first H1 title and first body paragraph from markdown documents', () => {
    const markdown = [
      '---',
      'author: analyst',
      '---',
      '',
      '# Feasibility Evaluation',
      '',
      'This report compares architecture coupling, runtime cost, and rollout options.',
      '',
      '## Details',
      'Second section.'
    ].join('\n')

    expect(extractMarkdownArtifactMetadata(markdown)).toEqual({
      title: 'Feasibility Evaluation',
      summary: 'This report compares architecture coupling, runtime cost, and rollout options.'
    })
  })

  it('safely copies artifacts into recipient deliverables/, deduplicates collisions, and formats payload + wakeup manifest', async () => {
    const root = await makeTempDir()
    const stateDir = join(root, 'state')
    const sourcePath = join(root, 'report.md')
    await writeFile(
      sourcePath,
      '# Architecture Assessment\n\nPrimary findings for the integration review.\n',
      'utf8'
    )

    const firstBatch = await stageReplyArtifacts({
      artifacts: [{ path: sourcePath }],
      recipientSessionId: 'session-parent-1',
      stateDirectory: stateDir,
      sourceBotName: 'Review Bot'
    })
    expect(firstBatch).toHaveLength(1)
    expect(firstBatch[0]).toMatchObject({
      file: 'deliverables/report.md',
      name: 'report.md',
      title: 'Architecture Assessment',
      summary: 'Primary findings for the integration review.',
      sourceBotName: 'Review Bot'
    })

    const secondBatch = await stageReplyArtifacts({
      artifacts: [
        {
          path: sourcePath,
          title: 'Custom Override Title',
          summary: 'Custom summary line'
        }
      ],
      recipientSessionId: 'session-parent-1',
      stateDirectory: stateDir,
      sourceBotName: 'Review Bot'
    })
    expect(secondBatch).toHaveLength(1)
    expect(secondBatch[0]).toMatchObject({
      file: 'deliverables/report-2.md',
      name: 'report-2.md',
      title: 'Custom Override Title',
      summary: 'Custom summary line',
      sourceBotName: 'Review Bot'
    })

    const recipientScratch = nativeChatScratchFolderFor(stateDir, 'session-parent-1')
    expect(await readFile(join(recipientScratch, 'deliverables', 'report.md'), 'utf8')).toContain(
      'Architecture Assessment'
    )
    expect(await readFile(join(recipientScratch, 'deliverables', 'report-2.md'), 'utf8')).toContain(
      'Architecture Assessment'
    )

    const payload = JSON.stringify({
      requestId: 'msg_req_1',
      botAnswer: { from: 'Review Bot', answers: 'your question', next: 'Finish the job.' },
      artifacts: firstBatch
    })
    expect(readPayloadDeliverableArtifacts(payload)).toEqual(firstBatch)

    const manifest = formatReplyArtifactManifest(firstBatch)
    expect(manifest).toContain('deliverables/report.md')
    expect(manifest).toContain('::orca-artifact{file="deliverables/report.md"')

    const msg: MessageRow = {
      id: 'msg_reply_1',
      sequence: 1,
      run_id: 'run_1',
      from_handle: 'orca_session_id:session-child-1',
      to_handle: 'orca_session_id:session-parent-1',
      type: 'status',
      priority: 'normal',
      subject: 'Re: Feasibility study',
      body: 'Completed the feasibility evaluation.',
      payload,
      thread_id: 'msg_req_1',
      reply_to: 'msg_req_1',
      read: 0,
      created_at: new Date().toISOString(),
      delivered_at: null,
      sender_pane_key: null,
      answer_sender_snapshot: null,
      whole_offer_operation_id: null
    }
    const banner = formatMessageBanner(msg)
    expect(banner).toContain('[Deliverable artifacts copied into this session deliverables/:]')
    expect(banner).toContain('deliverables/report.md')
    expect(banner).toContain('::orca-artifact{file="deliverables/report.md"')
  })

  it('rejects unsupported extensions, missing files, symlinks, and more than 10 artifacts', async () => {
    const root = await makeTempDir()
    const stateDir = join(root, 'state')
    const badExt = join(root, 'script.sh')
    await writeFile(badExt, '#!/bin/sh\necho hi', 'utf8')

    await expect(
      stageReplyArtifacts({
        artifacts: [{ path: badExt }],
        recipientSessionId: 'session-parent-2',
        stateDirectory: stateDir
      })
    ).rejects.toThrow(/unsupported extension/i)

    const validFile = join(root, 'notes.txt')
    await writeFile(validFile, 'hello', 'utf8')
    await expect(
      stageReplyArtifacts({
        artifacts: Array.from({ length: 11 }, () => ({ path: validFile })),
        recipientSessionId: 'session-parent-2',
        stateDirectory: stateDir
      })
    ).rejects.toThrow(/at most 10/i)

    const linkPath = join(root, 'linked-notes.txt')
    try {
      await symlink(validFile, linkPath)
      await expect(
        stageReplyArtifacts({
          artifacts: [{ path: linkPath }],
          recipientSessionId: 'session-parent-2',
          stateDirectory: stateDir
        })
      ).rejects.toThrow(/symbolic link/i)
    } catch {
      // Skip symlink creation assertion on environments without symlink privileges.
    }
  })

  it('sanitizes combining marks, Windows reserved names with trailing spaces, and CLOCK$', async () => {
    expect(sanitizeDeliverableFileName('\u0301accent.md')).toEqual({
      stem: 'accent',
      extension: '.md'
    })
    expect(sanitizeDeliverableFileName('\u0301.md')).toEqual({
      stem: 'artifact',
      extension: '.md'
    })
    expect(sanitizeDeliverableFileName('CON .md')).toEqual({
      stem: 'artifact-CON',
      extension: '.md'
    })
    expect(sanitizeDeliverableFileName('CLOCK$.md')).toEqual({
      stem: 'artifact-CLOCK',
      extension: '.md'
    })
    expect(sanitizeDeliverableFileName('AUX .foo.md')).toEqual({
      stem: 'artifact-AUX .foo',
      extension: '.md'
    })

    const root = await makeTempDir()
    const stateDir = join(root, 'state')
    const accentSource = join(root, '\u0301accent.md')
    await writeFile(accentSource, '# Accent Doc\n\nBody text.', 'utf8')
    const staged = await stageReplyArtifacts({
      artifacts: [{ path: accentSource }],
      recipientSessionId: 'session-accent-1',
      stateDirectory: stateDir
    })
    expect(staged[0]?.file).toBe('deliverables/accent.md')
  })

  it('trims multibyte UTF-8 cleanly on the 16 KiB markdown metadata prefix boundary and rejects unsupported routes', async () => {
    const root = await makeTempDir()
    const stateDir = join(root, 'state')
    const longMd = join(root, 'multibyte.md')
    const header = Buffer.from('# Multibyte Title\n\n', 'utf8')
    const pad = Buffer.alloc(16 * 1024 - header.length - 1, 'x')
    const boundary = Buffer.from('中tail', 'utf8')
    await writeFile(longMd, Buffer.concat([header, pad, boundary]))

    const staged = await stageReplyArtifacts({
      artifacts: [{ path: longMd }],
      recipientSessionId: 'session-utf8-1',
      stateDirectory: stateDir
    })
    expect(staged[0]?.title).toBe('Multibyte Title')
    expect(staged[0]?.summary?.includes('\uFFFD')).toBe(false)

    const sampleArtifacts = [{ path: longMd }]
    for (const route of ['helper', 'run', 'peer', 'remote'] as const) {
      expect(() => rejectUnsupportedReplyArtifacts(sampleArtifacts, route)).toThrow(
        /--artifact attachments are not supported/i
      )
    }
    expect(() => rejectUnsupportedReplyArtifacts(undefined, 'peer')).not.toThrow()
    expect(() => rejectUnsupportedReplyArtifacts([], 'remote')).not.toThrow()

    // Ensure deliverables directory contains only the completed valid copy.
    const deliverablesDir = join(
      nativeChatScratchFolderFor(stateDir, 'session-utf8-1'),
      'deliverables'
    )
    expect(await readdir(deliverablesDir)).toEqual(['multibyte.md'])
  })

  it('removes partial destination files when mid-copy oversize fails', async () => {
    const root = await makeTempDir()
    const stateDir = join(root, 'state')
    const oversizedMidCopy = join(root, 'partial-cleanup.txt')
    // Larger than one 64 KiB copy chunk so the first chunk is written before the second fails.
    await writeFile(oversizedMidCopy, Buffer.alloc(96 * 1024, 'a'))

    await expect(
      stageReplyArtifacts({
        artifacts: [{ path: oversizedMidCopy }],
        recipientSessionId: 'session-partial-1',
        stateDirectory: stateDir,
        maxCopyBytes: 64 * 1024
      })
    ).rejects.toThrow(/exceeds the 50 MiB limit/i)

    const deliverablesDir = join(
      nativeChatScratchFolderFor(stateDir, 'session-partial-1'),
      'deliverables'
    )
    expect(await readdir(deliverablesDir)).toEqual([])
  })
})
