// Shared parser and wakeup manifest formatter for reply-bubbled deliverable artifacts.

import { formatBytesOneDecimal } from '../../text/format-bytes'
import type { DeliverableArtifactMetadata } from './deliverable-artifact-types'
import { isSafeDeliverableArtifactPath } from './native-chat-deliverable-artifact-directive'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Parse validated deliverable artifact records from a stored reply message payload. */
export function readPayloadDeliverableArtifacts(
  payload: string | null | undefined
): DeliverableArtifactMetadata[] {
  if (!payload) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    if (!isRecord(parsed) || !('artifacts' in parsed)) {
      return []
    }
    const raw = parsed.artifacts
    if (!Array.isArray(raw)) {
      return []
    }
    const results: DeliverableArtifactMetadata[] = []
    for (const entry of raw) {
      if (!isRecord(entry)) {
        continue
      }
      if (
        typeof entry.file !== 'string' ||
        !isSafeDeliverableArtifactPath(entry.file) ||
        typeof entry.name !== 'string' ||
        entry.name.length === 0 ||
        typeof entry.sizeBytes !== 'number' ||
        !Number.isFinite(entry.sizeBytes) ||
        entry.sizeBytes < 0
      ) {
        continue
      }
      const sha256 =
        typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256)
          ? entry.sha256
          : undefined
      results.push({
        file: entry.file,
        name: entry.name,
        ...(typeof entry.title === 'string' && entry.title.trim().length > 0
          ? { title: entry.title.trim() }
          : {}),
        ...(typeof entry.summary === 'string' && entry.summary.trim().length > 0
          ? { summary: entry.summary.trim() }
          : {}),
        sizeBytes: entry.sizeBytes,
        ...(sha256 ? { sha256 } : {}),
        ...(typeof entry.sourceBotName === 'string' && entry.sourceBotName.trim().length > 0
          ? { sourceBotName: entry.sourceBotName.trim() }
          : {})
      })
    }
    return results
  } catch {
    return []
  }
}

function escapeDirectiveAttr(value: string): string {
  return value
    .replace(/["\\\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Machine-readable manifest appended to wakeup mail so the parent session can mount artifact cards directly. */
export function formatReplyArtifactManifest(
  artifacts: readonly DeliverableArtifactMetadata[]
): string {
  if (artifacts.length === 0) {
    return ''
  }
  const lines = ['[Deliverable artifacts copied into this session deliverables/:]']
  for (const artifact of artifacts) {
    const parts = [
      artifact.file,
      ...(artifact.title ? [`title="${escapeDirectiveAttr(artifact.title)}"`] : []),
      ...(artifact.summary ? [`summary="${escapeDirectiveAttr(artifact.summary)}"`] : []),
      `size=${formatBytesOneDecimal(artifact.sizeBytes)}`
    ]
    lines.push(`- ${parts.join(' | ')}`)
  }
  const first = artifacts[0]!
  const exampleAttrs = [
    `file="${first.file}"`,
    ...(first.title ? [`title="${escapeDirectiveAttr(first.title)}"`] : []),
    ...(first.summary ? [`summary="${escapeDirectiveAttr(first.summary)}"`] : [])
  ].join(' ')
  lines.push(`[To present after review, include on its own line: ::orca-artifact{${exampleAttrs}}]`)
  return lines.join('\n')
}
