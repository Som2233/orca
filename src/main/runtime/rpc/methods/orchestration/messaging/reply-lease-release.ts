// Atomic post-probe lease release, SLA timer cancellation, and staging commit for SRC-19.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  commitCrossBotDispatchStagingOnReply,
  resolveCrossBotDispatchLeaseOnReply
} from '../../../../../bots/cross-bot-dispatch-surface-lifecycle'
import {
  commitStagedWritableDir,
  getWatchdogLease,
  type WatchdogLeaseRecord
} from '../../../../../bots/execution-surface-provisioner'
import type { MountPathValidationOptions } from '../../../../../bot-capabilities/mount-path-policy'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { CrossBotAskWatchdog } from '../../../../orchestration/workers/turn-stops/cross-bot-ask-watchdog'
import { cancelRuntimeWatchdogLease } from '../../../../orchestration/workers/turn-stops/harness-runtime-lifecycle'

export type ReleaseLeaseAfterVerifiedReplyResult = {
  released: boolean
  lease: WatchdogLeaseRecord | null
  committedFiles: string[]
  timerCancelled: boolean
}

function parseWritablePathsFromLease(mountedResourcesJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(mountedResourcesJson)
    if (typeof parsed !== 'object' || parsed === null || !('writablePaths' in parsed)) {
      return []
    }
    const list = parsed.writablePaths
    return Array.isArray(list)
      ? list.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
        )
      : []
  } catch {
    return []
  }
}

/**
 * Upon passing Step 1 probes on an ask reply:
 * 1) Cancels any armed SLA timer on the watchdog (explicit or installed runtime watchdog)
 * 2) Commits staged `.orca-staging/<dispatchId>/` outputs into their target `writablePaths`
 * 3) Atomically transitions lease to `resolved`, incrementing `lease_epoch + 1` and freeing `surface_lock_key`
 */
export async function releaseLeaseAfterVerifiedReply(input: {
  db: OrchestrationDb
  askId: string
  watchdog?: Pick<CrossBotAskWatchdog, 'cancelSlaTimer'> | null
  pathOptions?: MountPathValidationOptions
  skipStagingCommit?: boolean
  now?: number
}): Promise<ReleaseLeaseAfterVerifiedReplyResult> {
  const existing = getWatchdogLease(input.db, input.askId)
  if (!existing || (existing.state !== 'active' && existing.state !== 'nudged')) {
    return { released: false, lease: existing, committedFiles: [], timerCancelled: false }
  }

  const timerCancelled =
    (input.watchdog?.cancelSlaTimer(input.askId) ?? false) ||
    cancelRuntimeWatchdogLease(input.db, input.askId)

  const committedFiles: string[] = []
  if (!input.skipStagingCommit) {
    const surfaceCommit = await commitCrossBotDispatchStagingOnReply(
      input.db,
      input.askId,
      input.pathOptions
    )
    committedFiles.push(...surfaceCommit.committedFiles)
    if (existing.dispatchId) {
      for (const writablePath of parseWritablePathsFromLease(existing.mountedResourcesJson)) {
        const stagingDir = join(writablePath, '.orca-staging', existing.dispatchId)
        const stat = await lstat(stagingDir).catch(() => null)
        if (!stat || !stat.isDirectory()) {
          continue
        }
        const committed = await commitStagedWritableDir({
          ...input.pathOptions,
          writablePath,
          dispatchId: existing.dispatchId
        })
        committedFiles.push(...committed.committedFiles)
      }
    }
  }

  const resolved = resolveCrossBotDispatchLeaseOnReply(input.db, input.askId, input.now)
  return {
    released: resolved !== null,
    lease: resolved,
    committedFiles,
    timerCancelled
  }
}
