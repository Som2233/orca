export const NATIVE_CHAT_ARTIFACT_DIRECTIVE_MARKER = '::orca-artifact{'
export const NATIVE_CHAT_ARTIFACT_DIRECTIVE_MAX_LINE_LENGTH = 768
export const NATIVE_CHAT_ARTIFACT_FILE_MAX_LENGTH = 160
export const NATIVE_CHAT_ARTIFACT_BASENAME_MAX_LENGTH = 128
export const NATIVE_CHAT_ARTIFACT_TITLE_MAX_LENGTH = 120
export const NATIVE_CHAT_ARTIFACT_SUMMARY_MAX_LENGTH = 240
export const NATIVE_CHAT_ARTIFACT_SOURCE_MAX_LENGTH = 60
export const NATIVE_CHAT_ARTIFACT_MAX_PER_MESSAGE = 16
export const NATIVE_CHAT_ARTIFACT_PREVIEW_MAX_BYTES = 512 * 1024
export const NATIVE_CHAT_ARTIFACT_HREF_PREFIX = 'artifact:'
export const NATIVE_CHAT_DELIVERABLES_SUBDIR = 'deliverables'
export const DELIVERABLES_CAS_DIR_NAME = 'deliverables-cas'

export const DELIVERABLE_ARTIFACT_ALLOWED_EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.html',
  '.htm',
  '.pdf',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg'
] as const

export const DELIVERABLE_ARTIFACT_TEXT_PREVIEW_EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.csv',
  '.yaml',
  '.yml'
] as const

export type DeliverableArtifactExtension = (typeof DELIVERABLE_ARTIFACT_ALLOWED_EXTENSIONS)[number]

export type DeliverableArtifactMimeKind =
  | 'markdown'
  | 'text'
  | 'html'
  | 'pdf'
  | 'json'
  | 'csv'
  | 'yaml'
  | 'image'

export type NativeChatDeliverableArtifactDirective = {
  file: string
  title: string | null
  summary: string | null
  source: string | null
}

/** Structured metadata for a deliverable artifact copied into a session's deliverables folder. */
export type DeliverableArtifactMetadata = {
  file: string
  name: string
  title?: string
  summary?: string
  sizeBytes: number
  sha256?: string
  sourceBotName?: string
}
