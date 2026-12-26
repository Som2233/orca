// Member-level artifact readers for Antigravity Swarm snapshots: narrator selection,
// SUBAGENT_STATE_KILLED override reads, worker transcript status tails, and remote anchors.

import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ParsedSwarmRoster } from '../../shared/antigravity-swarm/antigravity-swarm-parsers'
import {
  stopNoticeFromMessage,
  type UndeliveredStopNotice
} from '../../shared/antigravity-swarm/antigravity-swarm-background-commands'
import {
  summarizeSwarmTranscriptStatus,
  type SwarmTranscriptStatus
} from '../../shared/antigravity-swarm/antigravity-swarm-transcript-status'
import type {
  SwarmSnapshot,
  SwarmSourceAnchor
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  openContainedFileInBrain,
  readContainedBoundedFile,
  type RacyStatTextCache
} from './antigravity-swarm-contained-io'
import {
  isPathWithinRealBrain,
  isValidSwarmConversationId,
  resolveBrainSubpath
} from './antigravity-swarm-paths'

const MAX_SUBAGENT_META_BYTES = 16 * 1024
const TRANSCRIPT_TAIL_BYTES = 256 * 1024
const MAX_UNDELIVERED_MESSAGE_BYTES = 16 * 1024
const MAX_UNDELIVERED_MESSAGE_FILES = 64

export const sha256Short = (input: string): string =>
  createHash('sha256').update(input).digest('hex').slice(0, 32)

export function pickNarratorConvId(roster: ParsedSwarmRoster): string {
  let live: { convId: string; rank: number } | null = null
  let dead: { convId: string; rank: number } | null = null
  for (const m of Object.values(roster.members)) {
    if (m.narratorRank < 0 || !m.conversationId) {
      continue
    }
    if (m.killed) {
      if (!dead || m.narratorRank > dead.rank) {
        dead = { convId: m.conversationId, rank: m.narratorRank }
      }
    } else if (!live || m.narratorRank > live.rank) {
      live = { convId: m.conversationId, rank: m.narratorRank }
    }
  }
  return (live ?? dead)?.convId ?? ''
}

export async function readSubagentKilled(
  textCache: Pick<RacyStatTextCache, 'read'>,
  brainDir: string,
  rootConvId: string,
  childConvId: string
): Promise<boolean> {
  if (!childConvId || !isValidSwarmConversationId(childConvId)) {
    return false
  }
  const segments = childConvId.split('/')
  const leaf = segments.pop() ?? ''
  const metaPath = leaf
    ? resolveBrainSubpath(
        brainDir,
        rootConvId,
        '.system_generated',
        'subagents',
        ...segments,
        `${leaf}.json`
      )
    : null
  const read = metaPath ? await textCache.read(brainDir, metaPath, MAX_SUBAGENT_META_BYTES) : null
  if (read?.kind !== 'ok') {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(read.text)
    return (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      'state' in parsed &&
      typeof parsed.state === 'string' &&
      parsed.state.trim().toUpperCase() === 'SUBAGENT_STATE_KILLED'
    )
  } catch {
    return false
  }
}

async function readBoundedTranscriptTail(
  brainDir: string,
  transcriptPath: string
): Promise<{ lines: string[]; mtimeMs: number; size: number; ino: number } | null> {
  const opened = await openContainedFileInBrain(brainDir, transcriptPath)
  if (!opened.ok) {
    return null
  }
  try {
    const st = opened.stat
    if (!st.isFile()) {
      return null
    }
    const start = Math.max(0, st.size - TRANSCRIPT_TAIL_BYTES)
    const length = st.size - start
    if (length <= 0) {
      return { lines: [], mtimeMs: st.mtimeMs, size: st.size, ino: st.ino }
    }
    const buf = Buffer.allocUnsafe(length)
    let offset = 0
    while (offset < length) {
      const { bytesRead } = await opened.handle.read(buf, offset, length - offset, start + offset)
      if (bytesRead <= 0) {
        break
      }
      offset += bytesRead
    }
    let text = buf.subarray(0, offset).toString('utf8')
    if (start > 0) {
      const nl = text.indexOf('\n')
      text = nl !== -1 ? text.slice(nl + 1) : ''
    }
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
    return { lines, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino }
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => {})
  }
}

async function readUndeliveredStopNotices(
  brainDir: string,
  messagesDir: string
): Promise<UndeliveredStopNotice[]> {
  if (!(await isPathWithinRealBrain(brainDir, messagesDir))) {
    return []
  }
  let names: string[]
  try {
    names = await readdir(messagesDir)
  } catch {
    return []
  }
  const notices: UndeliveredStopNotice[] = []
  for (const name of names.slice(0, MAX_UNDELIVERED_MESSAGE_FILES)) {
    if (!name.endsWith('.json')) {
      continue
    }
    const read = await readContainedBoundedFile(
      brainDir,
      join(messagesDir, name),
      MAX_UNDELIVERED_MESSAGE_BYTES
    )
    if (read.kind !== 'ok') {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(read.buffer.toString('utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const sender = 'sender' in parsed && typeof parsed.sender === 'string' ? parsed.sender : ''
        const content =
          'content' in parsed && typeof parsed.content === 'string' ? parsed.content : ''
        if (sender && content) {
          const notice = stopNoticeFromMessage(sender, content)
          if (notice.all || notice.taskId) {
            notices.push(notice)
          }
        }
      }
    } catch {
      // ignore malformed pending message files
    }
  }
  return notices
}

export async function summarizeMemberTranscriptStatus(
  brainDir: string,
  convId: string
): Promise<{ summary: SwarmTranscriptStatus | null; key: string }> {
  const trPath =
    convId && isValidSwarmConversationId(convId)
      ? resolveBrainSubpath(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl')
      : null
  const trRead = trPath ? await readBoundedTranscriptTail(brainDir, trPath) : null
  if (!trRead) {
    return { summary: null, key: '-' }
  }
  const msgDir = resolveBrainSubpath(brainDir, convId, '.system_generated', 'messages')
  const stops = msgDir ? await readUndeliveredStopNotices(brainDir, msgDir) : []
  const summary = summarizeSwarmTranscriptStatus(trRead.lines, trRead.mtimeMs, stops)
  return {
    summary,
    key: `${trRead.mtimeMs}:${trRead.size}:${trRead.ino}:${summary.bgCommands.join(',')}`
  }
}

export const buildRemoteAnchorSnapshot = (
  swarmRootConvId: string,
  sourceAnchor: SwarmSourceAnchor
): SwarmSnapshot => ({
  id: swarmRootConvId,
  title: '',
  sourceAnchor,
  etag: sha256Short(`remote:${sourceAnchor.backend}:${sourceAnchor.swarmId}:${sourceAnchor.db}`),
  members: [],
  plan: null,
  view: null,
  viewError: '',
  systemAttention: []
})
