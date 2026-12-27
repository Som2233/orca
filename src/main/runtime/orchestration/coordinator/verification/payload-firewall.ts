// 4,000-token truncation firewall for Orca-delivered reply bodies, snapshots, and verifier bundles (SRC-15).
import { randomUUID } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'

export const ORCA_PAYLOAD_FIREWALL_MAX_TOKENS = 4_000
export const ORCA_PAYLOAD_FIREWALL_HEAD_TOKENS = 800
export const ORCA_PAYLOAD_FIREWALL_TAIL_TOKENS = 800

const CJK_CHAR_PATTERN = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g

/** CJK-safe token estimator matching SSOT (`cjk * 1.5 + nonCjkUtf8Bytes / 3.0`). */
export function estimateCjkSafeTokens(text: string): number {
  if (!text) {
    return 0
  }
  const cjkMatches = text.match(CJK_CHAR_PATTERN)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const nonCjkText = cjkCount > 0 ? text.replace(CJK_CHAR_PATTERN, '') : text
  const nonCjkBytes = Buffer.byteLength(nonCjkText, 'utf8')
  return Math.ceil(cjkCount * 1.5 + nonCjkBytes / 3)
}

function sliceLeadingTokens(text: string, tokenBudget: number): string {
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimateCjkSafeTokens(text.slice(0, mid)) <= tokenBudget) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return text.slice(0, lo)
}

function sliceTrailingTokens(text: string, tokenBudget: number): string {
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimateCjkSafeTokens(text.slice(text.length - mid)) <= tokenBudget) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return text.slice(text.length - lo)
}

export type PayloadFirewallInput = {
  payload: string
  spillDir: string
  label?: string
  maxTokens?: number
  headTokens?: number
  tailTokens?: number
}

export type PayloadFirewallResult = {
  text: string
  truncated: boolean
  originalTokens: number
  deliveredTokens: number
  spillPath: string | null
}

/**
 * Truncates Orca-delivered payloads exceeding 4,000 tokens by spilling the full body to disk
 * and retaining `Head 800 tok + Tail 800 tok + file pointer`.
 */
export async function truncateOrcaDeliveredPayload(
  input: PayloadFirewallInput
): Promise<PayloadFirewallResult> {
  const maxTokens = input.maxTokens ?? ORCA_PAYLOAD_FIREWALL_MAX_TOKENS
  const headTokens = input.headTokens ?? ORCA_PAYLOAD_FIREWALL_HEAD_TOKENS
  const tailTokens = input.tailTokens ?? ORCA_PAYLOAD_FIREWALL_TAIL_TOKENS
  const originalTokens = estimateCjkSafeTokens(input.payload)

  if (originalTokens <= maxTokens) {
    return {
      text: input.payload,
      truncated: false,
      originalTokens,
      deliveredTokens: originalTokens,
      spillPath: null
    }
  }

  await fsp.mkdir(input.spillDir, { recursive: true })
  const safeLabel = (input.label ?? 'payload').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48)
  const spillPath = join(
    input.spillDir,
    `${safeLabel}-${randomUUID().replace(/-/g, '').slice(0, 12)}.txt`
  )
  await fsp.writeFile(spillPath, input.payload, 'utf8')

  const head = sliceLeadingTokens(input.payload, headTokens).trimEnd()
  const tail = sliceTrailingTokens(input.payload, tailTokens).trimStart()
  const omittedTokens = Math.max(0, originalTokens - headTokens - tailTokens)
  const pointer = [
    '',
    `[Orca payload firewall truncated ~${omittedTokens} tokens (original ~${originalTokens} tokens). Full payload saved at: ${spillPath}]`,
    ''
  ].join('\n')
  const delivered = `${head}\n${pointer}\n${tail}`

  return {
    text: delivered,
    truncated: true,
    originalTokens,
    deliveredTokens: estimateCjkSafeTokens(delivered),
    spillPath
  }
}
