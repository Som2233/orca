// Open Bot Avatar math primitives, asymmetric blink, reading saccades, follow.ts, and velvet spring.
import type { AvatarRigSaccadeStyle } from '../../../../../shared/bots/bot-avatar-rig-contract'

export const TAU = Math.PI * 2
export const ATTEND_TAU = 0.3
export const FOLLOW_MIN_SIZE = 160

export type AvatarFollowState = {
  x: number
  y: number
  attention: number
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
export const smooth = (u: number): number => {
  const x = clamp(u, 0, 1)
  return x * x * (3 - 2 * x)
}
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k

/** Deterministic FNV-1a phase seed per bot id so sidebar avatars breathe and blink out of lockstep. */
export function hashBotSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function noise(seed: number, n: number): number {
  let h = (seed ^ Math.imul(n | 0, 0x9e3779b1)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** Natural asymmetric eyelid envelope: crisp 42% ease-in closure, soft 58% cubic ease-out opening. */
export function asymmetricBlinkWave(u: number): number {
  if (u <= 0 || u >= 1) {
    return 0
  }
  const closeSplit = 0.42
  if (u <= closeSplit) {
    const p = u / closeSplit
    return Math.sin(p * (Math.PI / 2)) * (0.25 + 0.75 * p)
  }
  const open = (u - closeSplit) / (1 - closeSplit)
  const inv = 1 - open
  return inv * inv * inv
}

/** OBA blinkAt with configurable interval, double-blink probability, and asymmetric eyelid curve. */
export function blinkAt(
  seed: number,
  t: number,
  intervalSec = 4.2,
  doubleBlinkRate = 0.22
): number {
  const slotLen = Math.max(1.5, intervalSec)
  const dur = 0.195
  const slot = Math.floor(t / slotLen)
  const jitterWindow = Math.max(0.5, slotLen - 1.3)
  let closure = 0
  for (const s of [slot - 1, slot]) {
    const start = s * slotLen + 0.45 + noise(seed, s * 2) * jitterWindow
    const doubleBlink = noise(seed, s * 2 + 1) > 1 - clamp(doubleBlinkRate, 0, 0.8)
    const starts = doubleBlink ? [start, start + 0.34] : [start]
    for (const b of starts) {
      const u = (t - b) / dur
      if (u > 0 && u < 1) {
        closure = Math.max(closure, asymmetricBlinkWave(u))
      }
    }
  }
  return closure
}

/** Idle eye saccades with centered bias. */
export function wanderAt(seed: number, t: number): [number, number] {
  const slotLen = 1.9
  const s = Math.floor(t / slotLen)
  const target = (k: number): [number, number] => {
    if (noise(seed, 1000 + k * 3) < 0.42) {
      return [0, 0]
    }
    return [(noise(seed, 1001 + k * 3) * 2 - 1) * 0.62, (noise(seed, 1002 + k * 3) * 2 - 1) * 0.38]
  }
  const a = target(s - 1)
  const b = target(s)
  const e = smooth((t - s * slotLen) / 0.18)
  return [mix(a[0], b[0], e), mix(a[1], b[1], e)]
}

const READING_STOPS = [-0.66, -0.2, 0.28, 0.72] as const

/** Working gaze scan: smooth step-and-dwell reading fixations, harmonic smooth scan, or calm drift. */
export function readingSaccadeAt(
  seed: number,
  t: number,
  style: AvatarRigSaccadeStyle = 'reading'
): [number, number] {
  if (style === 'smooth') {
    return [Math.sin(t * 2.2) * 0.68, 0.14 + 0.1 * Math.cos(t * 1.5)]
  }
  if (style === 'calm') {
    return [Math.sin(t * 1.25) * 0.36, 0.1 + 0.06 * Math.cos(t * 0.85)]
  }
  const stepSec = 0.78
  const idx = Math.floor(t / stepSec)
  const localU = (t - idx * stepSec) / stepSec
  const prevStop =
    READING_STOPS[
      (((idx - 1) % READING_STOPS.length) + READING_STOPS.length) % READING_STOPS.length
    ]
  const nextStop =
    READING_STOPS[((idx % READING_STOPS.length) + READING_STOPS.length) % READING_STOPS.length]
  const glide = smooth(localU / 0.28)
  const microJitter = (noise(seed, 500 + idx) - 0.5) * 0.08
  const line = Math.floor(idx / READING_STOPS.length) % 3
  const gx = mix(prevStop, nextStop, glide) + microJitter
  const gy = 0.1 + (line - 1) * 0.11 + 0.04 * Math.sin(t * 1.7)
  return [clamp(gx, -0.88, 0.88), clamp(gy, -0.45, 0.48)]
}

/** OBA follow.ts radial tanh soft saturation toward pointer position. */
export function pointerGaze(
  pointer: { x: number; y: number },
  box: { left: number; top: number; width: number; height: number },
  origin = { x: 0.5, y: 0.55 },
  softness = 1
): { x: number; y: number } {
  const reach = Math.max(box.width, box.height, FOLLOW_MIN_SIZE) * clamp(softness, 0.3, 2.5)
  const dx = (pointer.x - (box.left + box.width * origin.x)) / reach
  const dy = (pointer.y - (box.top + box.height * origin.y)) / reach
  const m = Math.hypot(dx, dy)
  if (!Number.isFinite(m) || m < 1e-9) {
    return { x: 0, y: 0 }
  }
  const k = Math.tanh(m) / m
  return { x: dx * k, y: dy * k }
}

export function followStep(
  state: AvatarFollowState,
  target: { x: number; y: number } | null,
  dt: number,
  gazeTauSec = 0.14,
  reduced = false
): AvatarFollowState {
  const goal = target ? { x: target.x, y: target.y, attention: 1 } : { x: 0, y: 0, attention: 0 }
  const step = clamp(dt, 0, 0.1)
  const tau = clamp(gazeTauSec, 0.03, 0.8)
  const ease = (tc: number) => (reduced ? 1 : 1 - Math.exp(-step / tc))
  const k = ease(target ? tau : ATTEND_TAU)
  return {
    x: state.x + (goal.x - state.x) * k,
    y: state.y + (goal.y - state.y) * k,
    attention: state.attention + (goal.attention - state.attention) * ease(ATTEND_TAU)
  }
}

/** Velvet 2nd-order damped spring with acceleration & velocity clamps for plush ear/ahoge motion. */
export class Spring1D {
  pos = 0
  vel = 0

  constructor(
    public k = 150,
    public c = 15
  ) {}

  configure(stiffness: number, damping: number): void {
    this.k = clamp(stiffness, 40, 450)
    this.c = clamp(damping, 4, 60)
  }

  impulse(dv: number): void {
    this.vel = clamp(this.vel + dv, -260, 260)
  }

  step(target: number, dt: number, reduced: boolean): number {
    if (reduced) {
      this.pos = target
      this.vel = 0
      return this.pos
    }
    const clampedDt = clamp(dt, 0, 0.05)
    const steps = clampedDt > 0.02 ? 2 : 1
    const h = clampedDt / steps
    for (let i = 0; i < steps; i += 1) {
      const acc = clamp(this.k * (target - this.pos) - this.c * this.vel, -4200, 4200)
      this.vel = clamp(this.vel + acc * h, -260, 260)
      this.pos += this.vel * h
    }
    return this.pos
  }
}
