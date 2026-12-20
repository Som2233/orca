// Open Bot Avatar 6-state pose calculation and continuous state blending.
import {
  DEFAULT_AVATAR_RIG_MOTION,
  type AvatarRigMotionConfig
} from '../../../../../shared/bots/bot-avatar-rig-contract'
import { blinkAt, clamp, mix, noise, readingSaccadeAt, TAU, wanderAt } from './avatar-motion-kernel'
import type { BotAvatarMotionState } from './avatar-motion-state'

const DONE_TURN_S = 3.87
const DONE_CYCLE_S = 6.2
const DONE_SWEEPS = 9
const CELEBRATION_END_S = 3.79
const CELEBRATION_SPEED = (DONE_SWEEPS * TAU + 0.5) / 2.4625

export type AvatarPose = {
  tx: number
  ty: number
  roll: number
  sx: number
  sy: number
  gazeX: number
  gazeY: number
  blink: number
  earL: number
  earR: number
  ahoge: number
  ribbonWork: number
  ribbonDone: number
  sweep: number
  waitDim: number
  blockedPulse: number
  blockedAlarm: number
  badgeThinking: number
  badgeWaiting: number
  badgeBlocked: number
  badgeDone: number
}

function celebrationSweep(t: number): number {
  const v = CELEBRATION_SPEED
  if (t <= 0) {
    return 0
  }
  if (t < 0.24) {
    return -0.25 * (1 - Math.cos((Math.PI * t) / 0.24))
  }
  if (t < 0.54) {
    return -0.5 + (v * (t - 0.24) ** 2) / 0.6
  }
  if (t < 2.54) {
    return -0.5 + v * (t - 0.39)
  }
  if (t < CELEBRATION_END_S) {
    return -0.5 + v * 2.15 + (1.25 * v * (1 - (1 - (t - 2.54) / 1.25) ** 4)) / 4
  }
  return DONE_SWEEPS * TAU
}

export function computeAvatarPose(
  state: BotAvatarMotionState,
  seed: number,
  timeSec: number,
  stateAgeSec: number,
  motion: AvatarRigMotionConfig = DEFAULT_AVATAR_RIG_MOTION,
  reduced = false
): AvatarPose {
  const t = reduced ? 0 : timeSec + noise(seed, 7) * 10
  const live = reduced ? 0 : 1
  const wave = (period: number, phase = 0) => (reduced ? 0 : Math.sin((TAU * t) / period + phase))
  const bp = motion.breathePeriodSec
  const ba = motion.breatheAmp
  const earScale = motion.earExpressiveness
  const ahogeScale = motion.ahogeBounce

  const p: AvatarPose = {
    tx: 0,
    ty: 0,
    roll: 0,
    sx: 1,
    sy: 1,
    gazeX: 0,
    gazeY: 0,
    blink: 0,
    earL: 0,
    earR: 0,
    ahoge: 0,
    ribbonWork: 0,
    ribbonDone: 0,
    sweep: 0,
    waitDim: 0,
    blockedPulse: 0,
    blockedAlarm: 0,
    badgeThinking: 0,
    badgeWaiting: 0,
    badgeBlocked: 0,
    badgeDone: 0
  }

  if (state === 'idle') {
    const breath = wave(bp, -Math.PI / 2)
    p.ty = reduced ? 0 : -4.2 * ba * (1 - Math.cos((TAU * t) / bp))
    p.roll = 1.6 * ba * wave(5.3, 2)
    p.tx = 2.2 * ba * wave(6.1)
    p.sy = 1 + 0.014 * ba * breath
    p.sx = 1 - 0.009 * ba * breath
    if (!reduced) {
      p.blink = blinkAt(seed, t, motion.blinkIntervalSec, motion.doubleBlinkRate)
      ;[p.gazeX, p.gazeY] = wanderAt(seed, t)
      p.earL = 2.2 * earScale * wave(4.3, 0.3)
      p.earR = -2 * earScale * wave(4.9, 1.4)
      p.ahoge = 4.2 * ahogeScale * wave(bp, -0.5)
      const twSlot = Math.floor(t / 5.4)
      const twStart = twSlot * 5.4 + 1.1 + noise(seed, 900 + twSlot) * 2.8
      const twU = (t - twStart) / 0.26
      if (twU > 0 && twU < 1) {
        const twitch = Math.sin(Math.PI * twU) * Math.sin(TAU * 2 * twU) * 7.5 * earScale
        if (noise(seed, 950 + twSlot) > 0.5) {
          p.earL -= twitch
        } else {
          p.earR += twitch
        }
      }
    }
    return p
  }

  if (state === 'thinking') {
    p.roll = -4.2 + 1.3 * wave(4.1)
    p.ty = reduced ? -3 : -5.5 * ba * (1 - Math.cos((TAU * t) / 5.2))
    p.tx = 2.5 * wave(7.3)
    p.gazeX = 0.68 + 0.15 * wave(5.6) + 0.06 * wave(2.9, 0.7)
    p.gazeY = -0.72 + 0.08 * wave(4.3, 1) + 0.04 * wave(6.7, 2.1)
    p.earL = (5.5 + 1.5 * wave(4.1, 0.4)) * earScale
    p.earR = (8.5 + 1.8 * wave(4.8, 1.7)) * earScale
    p.ahoge = (-6.5 + 3.8 * wave(3.6)) * ahogeScale
    if (!reduced) {
      p.blink = blinkAt(seed, t * 0.7, motion.blinkIntervalSec, motion.doubleBlinkRate)
    }
    p.badgeThinking = 1
    return p
  }

  if (state === 'working') {
    const beat = wave(0.72)
    p.roll = 2.4 + 0.75 * beat
    p.ty = -3.4 * (0.5 + 0.5 * beat) * live
    p.sy = 0.992 - 0.009 * beat
    p.sx = 1.006 + 0.006 * beat
    if (reduced) {
      p.gazeX = 0.25
      p.gazeY = 0.15
    } else {
      ;[p.gazeX, p.gazeY] = readingSaccadeAt(seed, t, motion.saccadeStyle)
      p.blink = blinkAt(seed, t * 1.25, motion.blinkIntervalSec, motion.doubleBlinkRate)
    }
    p.earL = (-5.2 + 1.4 * beat) * earScale
    p.earR = (-4.8 - 1.4 * beat) * earScale
    p.ahoge = (5.5 + 3.2 * beat) * ahogeScale
    p.ribbonWork = 1
    p.sweep = reduced ? 1.2 : t * 2.35
    return p
  }

  if (state === 'waiting') {
    const cyc = reduced ? 0 : (((t % 6.5) + 6.5) % 6.5) / 6.5
    const sigh = Math.sin(TAU * clamp(cyc / 0.33, 0, 1))
    p.roll = 5.6 + 1.2 * wave(6.4, 2)
    p.ty = -3 * (1 - Math.cos((TAU * t) / 6.5)) * live + 2.5
    p.sy = 1 + 0.022 * sigh
    p.sx = 1 - 0.011 * sigh
    p.earL = (-9.5 + 2.4 * sigh) * earScale
    p.earR = (10.5 - 2.4 * sigh) * earScale
    p.ahoge = (-10.5 + 2.8 * sigh) * ahogeScale
    p.waitDim = 1
    p.badgeWaiting = 1
    return p
  }

  if (state === 'blocked') {
    const cyc = reduced ? 0.15 : (((t % 2.6) + 2.6) % 2.6) / 2.6
    const alarm = cyc < 0.3 ? cyc / 0.3 : 1
    const jump = reduced ? 0 : Math.sin(Math.PI * alarm)
    const shake = reduced ? 0 : Math.sin(TAU * 3 * alarm) * (1 - alarm)
    p.ty = -11 * jump
    p.tx = 5.5 * shake
    p.roll = 3.8 * shake
    p.sy = 1.015 + 0.025 * jump
    p.sx = 0.99 - 0.015 * jump
    const shiver = reduced ? 0 : Math.sin(t * 42) * 1.4 * (0.35 + 0.65 * jump)
    p.earL = (9.5 + shiver) * earScale
    p.earR = (-9.5 - shiver) * earScale
    p.ahoge = (12 + shiver * 2.2) * ahogeScale
    p.blockedPulse = 0.5 + 0.5 * Math.sin(t * 5.2) * live
    p.blockedAlarm = jump
    p.badgeBlocked = 1
    return p
  }

  const age = !reduced && Number.isFinite(stateAgeSec) ? Math.max(0, stateAgeSec) : 0
  const length = DONE_CYCLE_S * (1 + 0.12 * noise(seed, 31))
  const cycle = Math.floor(age / length)
  const since = age - cycle * length
  const hopPeriod = 0.92
  const hp = reduced ? 0.25 : (((t % hopPeriod) + hopPeriod) % hopPeriod) / hopPeriod
  const air = 4 * hp * (1 - hp)
  const land = reduced ? 0 : clamp(1 - Math.min(hp, 1 - hp) / 0.14, 0, 1)
  p.ty = reduced ? -3 : -11.5 * air
  p.sy = 1 - 0.045 * land + 0.025 * air * live
  p.sx = 1 + 0.038 * land - 0.015 * air * live
  p.roll = 3.4 * wave(hopPeriod * 2)
  p.earL = (6.5 + 6 * air * live) * earScale
  p.earR = (-6.5 - 6 * air * live) * earScale
  p.ahoge = 10.5 * ahogeScale * wave(hopPeriod, 0.4)
  if (since < DONE_TURN_S && !reduced) {
    p.ribbonDone = clamp(since / 0.12, 0, 1) * clamp((DONE_TURN_S - since) / 0.55, 0, 1)
    p.sweep = (cycle % 2 ? -1 : 1) * Math.max(0, celebrationSweep(since))
  } else {
    p.ribbonDone = 0.28
    p.sweep = t * 1.4
  }
  p.badgeDone = 1
  return p
}

export function blendAvatarPoses(a: AvatarPose, b: AvatarPose, k: number): AvatarPose {
  return {
    tx: mix(a.tx, b.tx, k),
    ty: mix(a.ty, b.ty, k),
    roll: mix(a.roll, b.roll, k),
    sx: mix(a.sx, b.sx, k),
    sy: mix(a.sy, b.sy, k),
    gazeX: mix(a.gazeX, b.gazeX, k),
    gazeY: mix(a.gazeY, b.gazeY, k),
    blink: mix(a.blink, b.blink, k),
    earL: mix(a.earL, b.earL, k),
    earR: mix(a.earR, b.earR, k),
    ahoge: mix(a.ahoge, b.ahoge, k),
    ribbonWork: mix(a.ribbonWork, b.ribbonWork, k),
    ribbonDone: mix(a.ribbonDone, b.ribbonDone, k),
    sweep: mix(a.sweep, b.sweep, k),
    waitDim: mix(a.waitDim, b.waitDim, k),
    blockedPulse: mix(a.blockedPulse, b.blockedPulse, k),
    blockedAlarm: mix(a.blockedAlarm, b.blockedAlarm, k),
    badgeThinking: mix(a.badgeThinking, b.badgeThinking, k),
    badgeWaiting: mix(a.badgeWaiting, b.badgeWaiting, k),
    badgeBlocked: mix(a.badgeBlocked, b.badgeBlocked, k),
    badgeDone: mix(a.badgeDone, b.badgeDone, k)
  }
}
