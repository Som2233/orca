// Strict validator for Avatar Rig Contract v1.0 / v1.1 / v1.2 manifests.
import {
  AVATAR_RIG_AHOGE_Z_ORDERS,
  AVATAR_RIG_LIVE_EYES_MODES,
  BOT_AVATAR_RIG_MAX_CANVAS,
  BOT_AVATAR_RIG_MAX_FILES,
  BOT_AVATAR_RIG_MIN_CANVAS,
  isSafeRigPngFilename,
  listAvatarRigReferencedFiles,
  type AvatarRigExpressionSpec,
  type AvatarRigEyeSpec,
  type AvatarRigEyes,
  type AvatarRigKeepsLiveEyes,
  type AvatarRigLayers,
  type AvatarRigManifest,
  type AvatarRigPivots,
  type AvatarRigPoint
} from './bot-avatar-rig-contract'
import {
  isRecord,
  matchRigEnum,
  readBoundedNumber,
  validateRigEffects,
  validateRigMotion,
  validateRigPalette
} from './bot-avatar-rig-style-validation'

export type AvatarRigValidationResult =
  | { ok: true; manifest: AvatarRigManifest; files: string[] }
  | { ok: false; reason: string }

const CHARACTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const EXPRESSION_KEY_RE = /^[A-Za-z0-9_-]{1,32}$/
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const OPTIONAL_LAYER_KEYS = [
  'cutoutOriginal',
  'earLeft',
  'earRight',
  'ahoge',
  'baseHeadNoEars',
  'eyeMaskLeft',
  'eyeMaskRight',
  'irisLeft',
  'irisRight',
  'lashesBangsTop',
  'foregroundTop'
] as const

function invalid(reason: string): AvatarRigValidationResult {
  return { ok: false, reason }
}

function readPoint(
  value: unknown,
  maxW: number,
  maxH: number,
  label: string
): AvatarRigPoint | string {
  if (!isRecord(value)) {
    return `${label} must be an object with x and y`
  }
  const x = readBoundedNumber(value.x, -maxW, maxW * 2, `${label}.x`)
  if (typeof x === 'string') {
    return x
  }
  const y = readBoundedNumber(value.y, -maxH, maxH * 2, `${label}.y`)
  return typeof y === 'string' ? y : { x, y }
}

function readEyeSpec(
  value: unknown,
  w: number,
  h: number,
  label: string
): AvatarRigEyeSpec | string {
  if (!isRecord(value)) {
    return `${label} must be an object`
  }
  const centerX = readBoundedNumber(value.centerX, 0, w, `${label}.centerX`)
  if (typeof centerX === 'string') {
    return centerX
  }
  const centerY = readBoundedNumber(value.centerY, 0, h, `${label}.centerY`)
  if (typeof centerY === 'string') {
    return centerY
  }
  const maxOffsetX = readBoundedNumber(value.maxOffsetX, 0, 64, `${label}.maxOffsetX`)
  if (typeof maxOffsetX === 'string') {
    return maxOffsetX
  }
  const maxOffsetY = readBoundedNumber(value.maxOffsetY, 0, 64, `${label}.maxOffsetY`)
  return typeof maxOffsetY === 'string' ? maxOffsetY : { centerX, centerY, maxOffsetX, maxOffsetY }
}

function validateLayers(raw: unknown): AvatarRigLayers | string {
  if (!isRecord(raw) || !isSafeRigPngFilename(raw.baseHeadEyesEmpty)) {
    return 'layers.baseHeadEyesEmpty must be a safe relative .png filename'
  }
  const layers: AvatarRigLayers = { baseHeadEyesEmpty: raw.baseHeadEyesEmpty }
  for (const key of OPTIONAL_LAYER_KEYS) {
    const value = raw[key]
    if (value === undefined || value === null) {
      continue
    }
    if (!isSafeRigPngFilename(value)) {
      return `layers.${key} must be a safe relative .png filename`
    }
    layers[key] = value
  }
  return layers
}

function parseKeepsLiveEyes(value: unknown): AvatarRigKeepsLiveEyes | undefined {
  if (value === true || value === false || value === 'left-only' || value === 'right-only') {
    return value
  }
  return undefined
}

function validateExpressions(raw: unknown): Record<string, AvatarRigExpressionSpec> | string {
  if (raw === undefined) {
    return {}
  }
  if (!isRecord(raw)) {
    return 'expressions must be an object'
  }
  const entries = Object.entries(raw)
  if (entries.length > 16) {
    return 'expressions may define at most 16 entries'
  }
  const out: Record<string, AvatarRigExpressionSpec> = {}
  for (const name of Object.keys(raw)) {
    if (!Object.hasOwn(raw, name)) {
      continue
    }
    if (FORBIDDEN_RECORD_KEYS.has(name) || !EXPRESSION_KEY_RE.test(name)) {
      return `expressions.${name} has an invalid key`
    }
    const spec = raw[name]
    if (!isRecord(spec) || !isSafeRigPngFilename(spec.file)) {
      return `expressions.${name}.file must be a safe relative .png filename`
    }
    const keeps = parseKeepsLiveEyes(spec.keepsLiveEyes)
    if (keeps === undefined) {
      return `expressions.${name}.keepsLiveEyes must be a boolean, 'left-only', or 'right-only'`
    }
    Object.defineProperty(out, name, {
      value: { file: spec.file, keepsLiveEyes: keeps },
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

function validatePivots(raw: unknown, w: number, h: number): AvatarRigPivots | string {
  if (!isRecord(raw)) {
    return 'pivots must be an object'
  }
  const headCenter = readPoint(raw.headCenter, w, h, 'pivots.headCenter')
  if (typeof headCenter === 'string') {
    return headCenter
  }
  const pivots: AvatarRigPivots = { headCenter }
  for (const key of ['earLeft', 'earRight', 'ahoge'] as const) {
    const val = raw[key]
    if (val === undefined || val === null) {
      continue
    }
    const point = readPoint(val, w, h, `pivots.${key}`)
    if (typeof point === 'string') {
      return point
    }
    pivots[key] = point
  }
  return pivots
}

function validateEyes(raw: unknown, w: number, h: number): AvatarRigEyes | string {
  const eyes: AvatarRigEyes = {}
  if (raw === undefined) {
    return eyes
  }
  if (!isRecord(raw)) {
    return 'eyes must be an object'
  }
  for (const side of ['left', 'right'] as const) {
    const val = raw[side]
    if (val === undefined || val === null) {
      continue
    }
    const parsed = readEyeSpec(val, w, h, `eyes.${side}`)
    if (typeof parsed === 'string') {
      return parsed
    }
    eyes[side] = parsed
  }
  return eyes
}

/** Validates and normalizes an untrusted rig.json payload (Contract v1.0 / v1.1 / v1.2). */
export function validateAvatarRigManifest(raw: unknown): AvatarRigValidationResult {
  if (!isRecord(raw)) {
    return invalid('rig.json must be a JSON object')
  }
  if (
    typeof raw.version !== 'number' ||
    !Number.isFinite(raw.version) ||
    raw.version < 1 ||
    raw.version >= 2
  ) {
    return invalid('rig.json version must be a 1.x number (>= 1 and < 2)')
  }
  const version = raw.version
  let character: string | undefined
  if (raw.character !== undefined) {
    if (typeof raw.character !== 'string' || !CHARACTER_ID_RE.test(raw.character)) {
      return invalid('character must be a short alphanumeric identifier')
    }
    character = raw.character
  }
  if (!isRecord(raw.canvas)) {
    return invalid('canvas must be an object with width and height')
  }
  const width = readBoundedNumber(
    raw.canvas.width,
    BOT_AVATAR_RIG_MIN_CANVAS,
    BOT_AVATAR_RIG_MAX_CANVAS,
    'canvas.width',
    true
  )
  if (typeof width === 'string') {
    return invalid(width)
  }
  const height = readBoundedNumber(
    raw.canvas.height,
    BOT_AVATAR_RIG_MIN_CANVAS,
    BOT_AVATAR_RIG_MAX_CANVAS,
    'canvas.height',
    true
  )
  if (typeof height === 'string') {
    return invalid(height)
  }
  let defaultLiveEyes: AvatarRigManifest['defaultLiveEyes'] = 'both'
  if (raw.defaultLiveEyes !== undefined) {
    const mode = matchRigEnum(AVATAR_RIG_LIVE_EYES_MODES, raw.defaultLiveEyes)
    if (!mode) {
      return invalid(`defaultLiveEyes must be one of: ${AVATAR_RIG_LIVE_EYES_MODES.join(', ')}`)
    }
    defaultLiveEyes = mode
  }
  let ahogeZOrder: AvatarRigManifest['ahogeZOrder'] = 'back'
  if (raw.ahogeZOrder !== undefined) {
    const order = matchRigEnum(AVATAR_RIG_AHOGE_Z_ORDERS, raw.ahogeZOrder)
    if (!order) {
      return invalid(`ahogeZOrder must be one of: ${AVATAR_RIG_AHOGE_Z_ORDERS.join(', ')}`)
    }
    ahogeZOrder = order
  }
  const palette = validateRigPalette(raw.palette)
  if (typeof palette === 'string') {
    return invalid(palette)
  }
  const pivots = validatePivots(raw.pivots, width, height)
  if (typeof pivots === 'string') {
    return invalid(pivots)
  }
  const eyes = validateEyes(raw.eyes, width, height)
  if (typeof eyes === 'string') {
    return invalid(eyes)
  }
  const layers = validateLayers(raw.layers)
  if (typeof layers === 'string') {
    return invalid(layers)
  }
  const expressions = validateExpressions(raw.expressions)
  if (typeof expressions === 'string') {
    return invalid(expressions)
  }
  const motion = validateRigMotion(raw.motion)
  if (typeof motion === 'string') {
    return invalid(motion)
  }
  const effects = validateRigEffects(raw.effects, palette)
  if (typeof effects === 'string') {
    return invalid(effects)
  }
  const manifest: AvatarRigManifest = {
    version,
    ...(character ? { character } : {}),
    canvas: { width, height },
    defaultLiveEyes,
    ahogeZOrder,
    palette,
    pivots,
    eyes,
    layers,
    expressions,
    motion,
    effects
  }
  const files = listAvatarRigReferencedFiles(manifest)
  if (files.length > BOT_AVATAR_RIG_MAX_FILES) {
    return invalid(
      `rig.json references ${files.length} files, exceeding the limit of ${BOT_AVATAR_RIG_MAX_FILES}`
    )
  }
  return { ok: true, manifest, files }
}
