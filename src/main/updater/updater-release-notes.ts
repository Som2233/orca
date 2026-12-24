import type { UpdateInfo } from 'electron-updater'
import { normalizeReleaseNotes } from '../../shared/updater/release-notes'
import type { UpdateStatus } from '../../shared/updater/update-status-types'

export function extractReleaseNotesField(raw: unknown): { releaseNotes?: string } {
  const releaseNotes = normalizeReleaseNotes(raw)
  return releaseNotes ? { releaseNotes } : {}
}

export function buildDownloadedUpdateStatus(
  info: Pick<UpdateInfo, 'version' | 'releaseNotes'>,
  releaseUrl: string | undefined
): Extract<UpdateStatus, { state: 'downloaded' }> {
  return {
    state: 'downloaded',
    version: info.version,
    releaseUrl,
    ...extractReleaseNotesField(info.releaseNotes)
  }
}
