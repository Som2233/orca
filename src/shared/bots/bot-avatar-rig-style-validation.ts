// Validation primitives plus palette, motion, and effects sections of Avatar Rig Contract v1.2.
import {
  AVATAR_RIG_DONE_PARTICLE_STYLES,
  AVATAR_RIG_SACCADE_STYLES,
  AVATAR_RIG_WORKING_STYLES,
  DEFAULT_AVATAR_RIG_MOTION,
  DEFAULT_AVATAR_RIG_PALETTE,
  createDefaultAvatarRigEffects,
  isSafeRigColor,
  type AvatarRigEffectsConfig,
  type AvatarRigMotionConfig,
  type AvatarRigPalette
} from './bot-avatar-rig-contract'

export type RecordLike = Record<string, unknown>

export function isRecord(value: unknown): value is RecordLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readBoundedNumber(
  value: unknown,
  min: number,
  max: number,
  label: string,
  integer = false
): number | string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return `${label} must be a finite number`
  }
  if (integer && !Number.isInteger(value)) {
    return `${label} must be an integer`
  }
  if (value < min || value > max) {
    return `${label} must be between ${min} and ${max}`
  }
  return value
}

function readOptionalNumber(
  raw: RecordLike,
  key: string,
  fallback: number,
  min: number,
  max: number,
  prefix: string
): number | string {
  return raw[key] === undefined
    ? fallback
    : readBoundedNumber(raw[key], min, max, `${prefix}.${key}`)
}

function readColor(value: unknown, fallback: string, label: string): string | { reason: string } {
  if (value === undefined) {
    return fallback
  }
  if (!isSafeRigColor(value)) {
    return { reason: `${label} must be a valid hex, rgb(), or rgba() color` }
  }
  return value.trim()
}

function readColorList(
  value: unknown,
  fallback: readonly string[],
  maxCount: number,
  label: string
): readonly string[] | string {
  if (value === undefined) {
    return fallback
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > maxCount) {
    return `${label} must be an array of 1 to ${maxCount} colors`
  }
  const colors: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    if (!isSafeRigColor(value[i])) {
      return `${label}[${i}] must be a valid hex, rgb(), or rgba() color`
    }
    colors.push(value[i].trim())
  }
  return colors
}

export function matchRigEnum<T extends string>(list: readonly T[], value: unknown): T | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  for (const item of list) {
    if (item === value) {
      return item
    }
  }
  return undefined
}

export function validateRigPalette(raw: unknown): AvatarRigPalette | string {
  if (raw === undefined) {
    return { ...DEFAULT_AVATAR_RIG_PALETTE }
  }
  if (!isRecord(raw)) {
    return 'palette must be an object'
  }
  const out: AvatarRigPalette = { ...DEFAULT_AVATAR_RIG_PALETTE }
  for (const key of ['primary', 'secondary', 'hairDark', 'bgRef'] as const) {
    const color = readColor(raw[key], out[key], `palette.${key}`)
    if (typeof color !== 'string') {
      return color.reason
    }
    out[key] = color
  }
  return out
}

const MOTION_BOUNDS: [keyof Omit<AvatarRigMotionConfig, 'saccadeStyle'>, number, number][] = [
  ['transitionMs', 80, 1500],
  ['breathePeriodSec', 1.2, 12],
  ['breatheAmp', 0, 2.5],
  ['gazeTauSec', 0.03, 0.8],
  ['gazeSoftness', 0.3, 2.5],
  ['blinkIntervalSec', 1.5, 15],
  ['doubleBlinkRate', 0, 0.8],
  ['blinkInMs', 60, 400],
  ['earStiffness', 40, 450],
  ['earDamping', 4, 60],
  ['earExpressiveness', 0, 2.5],
  ['ahogeBounce', 0, 2.5],
  ['headFollowScale', 0, 2.5]
]

export function validateRigMotion(raw: unknown): AvatarRigMotionConfig | string {
  if (raw === undefined) {
    return { ...DEFAULT_AVATAR_RIG_MOTION }
  }
  if (!isRecord(raw)) {
    return 'motion must be an object'
  }
  const out: AvatarRigMotionConfig = { ...DEFAULT_AVATAR_RIG_MOTION }
  for (const [key, min, max] of MOTION_BOUNDS) {
    const parsed = readOptionalNumber(raw, key, out[key], min, max, 'motion')
    if (typeof parsed === 'string') {
      return parsed
    }
    out[key] = parsed
  }
  if (raw.saccadeStyle !== undefined) {
    const style = matchRigEnum(AVATAR_RIG_SACCADE_STYLES, raw.saccadeStyle)
    if (!style) {
      return `motion.saccadeStyle must be one of: ${AVATAR_RIG_SACCADE_STYLES.join(', ')}`
    }
    out.saccadeStyle = style
  }
  return out
}

export function validateRigEffects(
  raw: unknown,
  palette: AvatarRigPalette
): AvatarRigEffectsConfig | string {
  const defaults = createDefaultAvatarRigEffects(palette)
  if (raw === undefined) {
    return defaults
  }
  if (!isRecord(raw)) {
    return 'effects must be an object'
  }
  const out: AvatarRigEffectsConfig = { ...defaults }
  if (raw.workingStyle !== undefined) {
    const style = matchRigEnum(AVATAR_RIG_WORKING_STYLES, raw.workingStyle)
    if (!style) {
      return `effects.workingStyle must be one of: ${AVATAR_RIG_WORKING_STYLES.join(', ')}`
    }
    out.workingStyle = style
  }
  if (raw.doneParticleStyle !== undefined) {
    const style = matchRigEnum(AVATAR_RIG_DONE_PARTICLE_STYLES, raw.doneParticleStyle)
    if (!style) {
      return `effects.doneParticleStyle must be one of: ${AVATAR_RIG_DONE_PARTICLE_STYLES.join(', ')}`
    }
    out.doneParticleStyle = style
  }
  const ribbonColors = readColorList(
    raw.ribbonColors,
    defaults.ribbonColors,
    4,
    'effects.ribbonColors'
  )
  if (typeof ribbonColors === 'string') {
    return ribbonColors
  }
  const doneColors = readColorList(raw.doneColors, defaults.doneColors, 6, 'effects.doneColors')
  if (typeof doneColors === 'string') {
    return doneColors
  }
  out.ribbonColors = ribbonColors
  out.doneColors = doneColors
  for (const [key, min, max] of [
    ['ribbonWidth', 0.4, 2.5],
    ['ribbonSpeed', 0.25, 3],
    ['ribbonGlow', 0, 1.5]
  ] as const) {
    const val = readOptionalNumber(raw, key, out[key], min, max, 'effects')
    if (typeof val === 'string') {
      return val
    }
    out[key] = val
  }
  for (const key of ['thinkingDotColor', 'blockedRingColor', 'waitingTint'] as const) {
    const color = readColor(raw[key], out[key], `effects.${key}`)
    if (typeof color !== 'string') {
      return color.reason
    }
    out[key] = color
  }
  return out
}
