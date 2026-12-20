// Generic Avatar Rig Contract v1.2 (backward-compatible with v1.0 / v1.1).

export const BOT_AVATAR_RIG_DIR = 'avatar-rig'
export const BOT_AVATAR_RIG_MANIFEST = 'rig.json'
export const BOT_AVATAR_RIG_MAX_FILES = 32
export const BOT_AVATAR_RIG_MAX_FILE_BYTES = 2 * 1024 * 1024
export const BOT_AVATAR_RIG_MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const BOT_AVATAR_RIG_MIN_CANVAS = 64
export const BOT_AVATAR_RIG_MAX_CANVAS = 2048

export const AVATAR_RIG_LIVE_EYES_MODES = ['both', 'left-only', 'right-only'] as const
export type AvatarRigLiveEyesMode = (typeof AVATAR_RIG_LIVE_EYES_MODES)[number]

export const AVATAR_RIG_AHOGE_Z_ORDERS = ['back', 'front'] as const
export type AvatarRigAhogeZOrder = (typeof AVATAR_RIG_AHOGE_Z_ORDERS)[number]

export const AVATAR_RIG_SACCADE_STYLES = ['reading', 'smooth', 'calm'] as const
export type AvatarRigSaccadeStyle = (typeof AVATAR_RIG_SACCADE_STYLES)[number]

export const AVATAR_RIG_WORKING_STYLES = [
  'ribbon',
  'palette-wave',
  'scan-ring',
  'radar-sweep'
] as const
export type AvatarRigWorkingStyle = (typeof AVATAR_RIG_WORKING_STYLES)[number]

export const AVATAR_RIG_DONE_PARTICLE_STYLES = ['sparkle', 'petal', 'confetti', 'ring'] as const
export type AvatarRigDoneParticleStyle = (typeof AVATAR_RIG_DONE_PARTICLE_STYLES)[number]

export type AvatarRigKeepsLiveEyes = boolean | 'left-only' | 'right-only'

export type AvatarRigPoint = {
  x: number
  y: number
}

export type AvatarRigEyeSpec = {
  centerX: number
  centerY: number
  maxOffsetX: number
  maxOffsetY: number
}

export type AvatarRigPalette = {
  primary: string
  secondary: string
  hairDark: string
  bgRef: string
}

export type AvatarRigPivots = {
  headCenter: AvatarRigPoint
  earLeft?: AvatarRigPoint | null
  earRight?: AvatarRigPoint | null
  ahoge?: AvatarRigPoint | null
}

export type AvatarRigEyes = {
  left?: AvatarRigEyeSpec | null
  right?: AvatarRigEyeSpec | null
}

export type AvatarRigLayers = {
  baseHeadEyesEmpty: string
  cutoutOriginal?: string | null
  earLeft?: string | null
  earRight?: string | null
  ahoge?: string | null
  baseHeadNoEars?: string | null
  eyeMaskLeft?: string | null
  eyeMaskRight?: string | null
  irisLeft?: string | null
  irisRight?: string | null
  lashesBangsTop?: string | null
  foregroundTop?: string | null
}

export type AvatarRigExpressionSpec = {
  file: string
  keepsLiveEyes: AvatarRigKeepsLiveEyes
}

export type AvatarRigMotionConfig = {
  transitionMs: number
  breathePeriodSec: number
  breatheAmp: number
  gazeTauSec: number
  gazeSoftness: number
  blinkIntervalSec: number
  doubleBlinkRate: number
  blinkInMs: number
  earStiffness: number
  earDamping: number
  earExpressiveness: number
  ahogeBounce: number
  headFollowScale: number
  saccadeStyle: AvatarRigSaccadeStyle
}

export type AvatarRigEffectsConfig = {
  workingStyle: AvatarRigWorkingStyle
  ribbonColors: readonly string[]
  ribbonWidth: number
  ribbonSpeed: number
  ribbonGlow: number
  doneParticleStyle: AvatarRigDoneParticleStyle
  doneColors: readonly string[]
  thinkingDotColor: string
  blockedRingColor: string
  waitingTint: string
}

export type AvatarRigManifest = {
  version: number
  character?: string
  canvas: { width: number; height: number }
  defaultLiveEyes: AvatarRigLiveEyesMode
  ahogeZOrder: AvatarRigAhogeZOrder
  palette: AvatarRigPalette
  pivots: AvatarRigPivots
  eyes: AvatarRigEyes
  layers: AvatarRigLayers
  expressions: Record<string, AvatarRigExpressionSpec>
  motion: AvatarRigMotionConfig
  effects: AvatarRigEffectsConfig
}

export const DEFAULT_AVATAR_RIG_PALETTE: AvatarRigPalette = {
  primary: '#f472b6',
  secondary: '#60a5fa',
  hairDark: '#242126',
  bgRef: '#26262a'
}

export const DEFAULT_AVATAR_RIG_MOTION: AvatarRigMotionConfig = {
  transitionMs: 420,
  breathePeriodSec: 3.6,
  breatheAmp: 1,
  gazeTauSec: 0.14,
  gazeSoftness: 1,
  blinkIntervalSec: 4.2,
  doubleBlinkRate: 0.22,
  blinkInMs: 145,
  earStiffness: 150,
  earDamping: 15,
  earExpressiveness: 1,
  ahogeBounce: 1,
  headFollowScale: 1,
  saccadeStyle: 'reading'
}

export function createDefaultAvatarRigEffects(
  palette: Pick<AvatarRigPalette, 'primary' | 'secondary'> = DEFAULT_AVATAR_RIG_PALETTE
): AvatarRigEffectsConfig {
  return {
    workingStyle: 'ribbon',
    ribbonColors: [palette.primary, palette.secondary, '#ffffff'],
    ribbonWidth: 1,
    ribbonSpeed: 1,
    ribbonGlow: 0.65,
    doneParticleStyle: 'sparkle',
    doneColors: [palette.primary, palette.secondary, '#fde047'],
    thinkingDotColor: '#c4b5fd',
    blockedRingColor: '#f59e0b',
    waitingTint: 'rgba(15, 23, 42, 0.22)'
  }
}

const SAFE_PNG_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.png$/
const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const RGB_COLOR_RE =
  /^rgba?\(\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\s*,\s*(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+))?\s*\)$/

/** Pure relative `.png` filename with no directory traversal, slashes, drive prefixes, or Windows device names. */
export function isSafeRigPngFilename(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_PNG_FILE_RE.test(value) &&
    !WINDOWS_RESERVED_BASENAME_RE.test(value) &&
    !value.includes('..') &&
    !value.includes('/') &&
    !value.includes('\\')
  )
}

/** Strictly allow hex, rgb(), or rgba() colors so untrusted manifests cannot inject CSS/Canvas syntax. */
export function isSafeRigColor(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  if (HEX_COLOR_RE.test(trimmed)) {
    return true
  }
  if (!RGB_COLOR_RE.test(trimmed)) {
    return false
  }
  const isRgba = trimmed.startsWith('rgba(')
  const commaCount = trimmed.split(',').length - 1
  return isRgba ? commaCount === 3 : commaCount === 2
}

/** Deduplicated list of every PNG filename referenced by `manifest.layers` and `manifest.expressions`. */
export function listAvatarRigReferencedFiles(manifest: AvatarRigManifest): string[] {
  const seen = new Set<string>()
  for (const file of Object.values(manifest.layers)) {
    if (typeof file === 'string' && file.length > 0) {
      seen.add(file)
    }
  }
  for (const spec of Object.values(manifest.expressions)) {
    seen.add(spec.file)
  }
  return [...seen].sort()
}

const ARCHIVE_ONLY_LAYER_KEYS = new Set(['cutoutOriginal', 'baseHeadNoEars'])

/** Deduplicated list of PNG filenames needed at render time (skips archive-only reference layers). */
export function listAvatarRigRenderableFiles(manifest: AvatarRigManifest): string[] {
  const seen = new Set<string>()
  for (const [key, file] of Object.entries(manifest.layers)) {
    if (!ARCHIVE_ONLY_LAYER_KEYS.has(key) && typeof file === 'string' && file.length > 0) {
      seen.add(file)
    }
  }
  for (const spec of Object.values(manifest.expressions)) {
    seen.add(spec.file)
  }
  return [...seen].sort()
}

/** Resolves which live eyes render by intersecting character default availability with the active expression. */
export function resolveLiveEyesForExpression(
  defaultLiveEyes: AvatarRigLiveEyesMode,
  keepsLiveEyes: AvatarRigKeepsLiveEyes,
  hasLeftAssets: boolean,
  hasRightAssets: boolean
): { left: boolean; right: boolean } {
  if (keepsLiveEyes === false) {
    return { left: false, right: false }
  }
  const defaultLeft = defaultLiveEyes === 'both' || defaultLiveEyes === 'left-only'
  const defaultRight = defaultLiveEyes === 'both' || defaultLiveEyes === 'right-only'
  if (keepsLiveEyes === 'left-only') {
    return { left: defaultLeft && hasLeftAssets, right: false }
  }
  if (keepsLiveEyes === 'right-only') {
    return { left: false, right: defaultRight && hasRightAssets }
  }
  return {
    left: defaultLeft && hasLeftAssets,
    right: defaultRight && hasRightAssets
  }
}
