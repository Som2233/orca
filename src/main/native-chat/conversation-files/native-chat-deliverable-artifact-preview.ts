import type { FileHandle } from 'node:fs/promises'

/** Trim any incomplete trailing UTF-8 sequence so bounded slices never decode broken code points. */
export function trimIncompleteTrailingUtf8(buffer: Buffer): Buffer {
  let end = buffer.length
  let continuationBytes = 0
  while (end > 0 && continuationBytes < 3 && (buffer[end - 1]! & 0xc0) === 0x80) {
    end -= 1
    continuationBytes += 1
  }
  if (end === 0) {
    return buffer.subarray(0, 0)
  }
  const lead = buffer[end - 1]!
  let expectedLength = 1
  if ((lead & 0x80) === 0) {
    expectedLength = 1
  } else if ((lead & 0xe0) === 0xc0) {
    expectedLength = 2
  } else if ((lead & 0xf0) === 0xe0) {
    expectedLength = 3
  } else if ((lead & 0xf8) === 0xf0) {
    expectedLength = 4
  } else {
    return buffer.subarray(0, end - 1)
  }
  const actualLength = buffer.length - (end - 1)
  return actualLength < expectedLength ? buffer.subarray(0, end - 1) : buffer
}

export async function readBoundedTextPreview(
  handle: FileHandle,
  maxBytes: number,
  reportedSize: number
): Promise<{ text: string; truncated: boolean } | null> {
  const probeSize = Math.min(Math.max(reportedSize, 0), maxBytes) + 1
  const buffer = Buffer.allocUnsafe(probeSize)
  let totalRead = 0
  while (totalRead < probeSize) {
    const { bytesRead } = await handle.read(buffer, totalRead, probeSize - totalRead, totalRead)
    if (bytesRead === 0) {
      break
    }
    totalRead += bytesRead
  }
  const truncated = reportedSize > maxBytes || totalRead > maxBytes
  const rawSlice = buffer.subarray(0, Math.min(totalRead, maxBytes))
  if (rawSlice.includes(0)) {
    return null
  }
  const utf8Slice = truncated ? trimIncompleteTrailingUtf8(rawSlice) : rawSlice
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(utf8Slice), truncated }
  } catch {
    return null
  }
}
