// Shared parser and wakeup manifest formatter for reply-bubbled deliverable artifacts.

import { formatBytesOneDecimal } from '../../text/format-bytes'
import type { DeliverableArtifactMetadata } from './deliverable-artifact-types'
import { isSafeDeliverableArtifactPath } from './native-chat-deliverable-artifact-directive'

/** Parse validated deliverable artifact records from a stored reply message payload. */
export function readPayloadDeliverableArtifacts(
  payload: string | null | undefined
): DeliverableArtifactMetadata[] {
  if (!payload) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    if (typeof parsed !== 'object' || parsed === null || !('artifacts' in parsed)) {
      return []
    }
    const raw = (parsed as { artifacts?: unknown }).artifacts
    if (!Array.isArray(raw)) {
      return []
    }
    const results: DeliverableArtifactMetadata[] = []
    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null) {
        continue
      }
      const record = entry as Record<string, unknown>
      if (
        typeof record.file !== 'string' ||
        !isSafeDeliverableArtifactPath(record.file) ||
        typeof record.name !== 'string' ||
        record.name.length === 0 ||
        typeof record.sizeBytes !== 'number' ||
        !Number.isFinite(record.sizeBytes) ||
        record.sizeBytes < 0
      ) {
        continue
      }
      results.push({
        file: record.file,
        name: record.name,
        ...(typeof record.title === 'string' && record.title.trim().length > 0
          ? { title: record.title.trim() }
          : {}),
        ...(typeof record.summary === 'string' && record.summary.trim().length > 0
          ? { summary: record.summary.trim() }
          : {}),
        sizeBytes: record.sizeBytes,
        ...(typeof record.sourceBotName === 'string' && record.sourceBotName.trim().length > 0
          ? { sourceBotName: record.sourceBotName.trim() }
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
