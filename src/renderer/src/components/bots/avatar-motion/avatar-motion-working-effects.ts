// Perimeter working & celebration effects for Avatar Rig Contract v1.2 (never occludes face/eyes).
import type { AvatarRigEffectsConfig } from '../../../../../shared/bots/bot-avatar-rig-contract'
import { TAU } from './avatar-motion-kernel'

function colorAt(list: readonly string[], index: number, fallback: string): string {
  return list[index % Math.max(1, list.length)] ?? fallback
}

function sizeWidthScale(sizeCss: number): number {
  if (sizeCss <= 28) {
    return 1.8
  }
  if (sizeCss <= 36) {
    return 1.55
  }
  if (sizeCss <= 64) {
    return 1.25
  }
  return 1
}

function drawCometArcs(
  ctx: CanvasRenderingContext2D,
  sweep: number,
  presence: number,
  isCelebration: boolean,
  isFront: boolean,
  effects: AvatarRigEffectsConfig,
  sizeCss: number
): void {
  const cx = 256
  const cy = 258
  const c0 = colorAt(effects.ribbonColors, 0, '#f472b6')
  const c1 = colorAt(effects.ribbonColors, 1, '#60a5fa')
  const cSpec = colorAt(effects.ribbonColors, 2, '#ffffff')
  const wScale = sizeWidthScale(sizeCss) * effects.ribbonWidth
  const glowScale = effects.ribbonGlow

  if (!isFront) {
    ctx.beginPath()
    ctx.arc(cx, cy, 242, 0, TAU)
    ctx.strokeStyle = isCelebration ? colorAt(effects.doneColors, 0, '#4ade80') : c0
    ctx.globalAlpha = presence * 0.22
    ctx.lineWidth = 6 * wScale
    ctx.stroke()
  }

  const comets = isCelebration
    ? [
        {
          r: 242,
          offset: 0,
          speed: 0.92,
          arc: 1.55,
          colA: colorAt(effects.doneColors, 0, c0),
          colB: colorAt(effects.doneColors, 2, '#fde047'),
          roll: 0.12
        },
        {
          r: 248,
          offset: 2.09,
          speed: 0.86,
          arc: 1.45,
          colA: colorAt(effects.doneColors, 1, c1),
          colB: c0,
          roll: -0.18
        },
        { r: 245, offset: 4.18, speed: 0.98, arc: 1.35, colA: '#4ade80', colB: c1, roll: 0.05 }
      ]
    : [
        { r: 242, offset: 0, speed: 1, arc: 2.15, colA: c0, colB: c1, roll: -0.1 },
        { r: 248, offset: Math.PI, speed: 0.94, arc: 1.95, colA: c1, colB: c0, roll: 0.1 }
      ]

  const segs = sizeCss <= 36 ? 18 : 26
  for (const cm of comets) {
    const head = sweep * cm.speed * effects.ribbonSpeed + cm.offset
    const cr = Math.cos(cm.roll)
    const sr = Math.sin(cm.roll)
    for (let s = 0; s < segs; s += 1) {
      const u0 = s / segs
      const u1 = (s + 1) / segs
      const lam0 = head - cm.arc * (1 - u0)
      const lam1 = head - cm.arc * (1 - u1)
      const frontHalf = Math.sin((lam0 + lam1) * 0.5) > 0.15
      if (frontHalf !== isFront) {
        continue
      }
      const px0 = cm.r * Math.cos(lam0)
      const py0 = cm.r * Math.sin(lam0) * 0.985
      const px1 = cm.r * Math.cos(lam1)
      const py1 = cm.r * Math.sin(lam1) * 0.985
      const x0 = cx + px0 * cr - py0 * sr
      const y0 = cy + px0 * sr + py0 * cr
      const x1 = cx + px1 * cr - py1 * sr
      const y1 = cy + px1 * sr + py1 * cr
      const w = (3.4 + 10.8 * u1 ** 1.35) * wScale
      const alpha = (0.08 + 0.88 * u1 ** 1.15) * presence
      const stroke = u1 > 0.5 ? cm.colA : cm.colB

      if (glowScale > 0.02) {
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.strokeStyle = stroke
        ctx.globalAlpha = alpha * 0.42 * glowScale
        ctx.lineWidth = w * 2
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.strokeStyle = stroke
      ctx.globalAlpha = alpha
      ctx.lineWidth = w
      ctx.stroke()
      if (u1 > 0.68) {
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.strokeStyle = cSpec
        ctx.globalAlpha = alpha * 0.72 * ((u1 - 0.68) / 0.32)
        ctx.lineWidth = w * 0.36
        ctx.stroke()
      }
    }
  }
}

function drawPaletteWave(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  sweep: number,
  presence: number,
  isFront: boolean,
  effects: AvatarRigEffectsConfig,
  sizeCss: number
): void {
  const cx = 256
  const cy = 256
  const wScale = sizeWidthScale(sizeCss) * effects.ribbonWidth
  const segs = sizeCss <= 36 ? 24 : 36
  const speed = sweep * effects.ribbonSpeed

  for (let s = 0; s < segs; s += 1) {
    const a0 = (s / segs) * TAU + speed * 0.45
    const a1 = ((s + 1) / segs) * TAU + speed * 0.45
    const mid = (a0 + a1) * 0.5
    if (Math.sin(mid) > 0.15 !== isFront) {
      continue
    }
    const r0 = 236 + 10 * Math.sin(a0 * 3 + nowSec * 2.4)
    const r1 = 236 + 10 * Math.sin(a1 * 3 + nowSec * 2.4)
    const col = colorAt(
      effects.ribbonColors,
      Math.floor((s / segs) * effects.ribbonColors.length),
      '#f472b6'
    )
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0)
    ctx.lineTo(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1)
    ctx.strokeStyle = col
    ctx.globalAlpha = presence * (0.55 + 0.3 * Math.sin(mid * 2 - nowSec * 3))
    ctx.lineWidth = 8.5 * wScale
    ctx.stroke()
  }

  if (isFront) {
    for (let i = 0; i < 6; i += 1) {
      const a = speed * 0.62 + (i * TAU) / 6
      const r = 242 + 8 * Math.sin(nowSec * 3.1 + i * 1.3)
      ctx.beginPath()
      ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 7 * wScale, 0, TAU)
      ctx.fillStyle = colorAt(effects.ribbonColors, i, '#ffffff')
      ctx.globalAlpha = presence * 0.88
      ctx.fill()
    }
  }
}

function drawScanRing(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  sweep: number,
  presence: number,
  isFront: boolean,
  effects: AvatarRigEffectsConfig,
  sizeCss: number
): void {
  const cx = 256
  const cy = 256
  const wScale = sizeWidthScale(sizeCss) * effects.ribbonWidth
  const c0 = colorAt(effects.ribbonColors, 0, '#60a5fa')
  const c1 = colorAt(effects.ribbonColors, 1, '#38bdf8')
  const rot = sweep * 0.65 * effects.ribbonSpeed

  if (!isFront) {
    ctx.beginPath()
    ctx.arc(cx, cy, 240, 0, TAU)
    ctx.strokeStyle = c0
    ctx.globalAlpha = presence * 0.2
    ctx.lineWidth = 4.5 * wScale
    ctx.stroke()
    return
  }

  const segments = 6
  const step = TAU / segments
  for (let i = 0; i < segments; i += 1) {
    const start = rot + i * step
    const pulse = 0.45 + 0.55 * Math.sin(nowSec * 4.2 + i * 1.1)
    ctx.beginPath()
    ctx.arc(cx, cy, 242, start, start + step * 0.58)
    ctx.strokeStyle = i % 2 === 0 ? c0 : c1
    ctx.globalAlpha = presence * (0.45 + 0.5 * pulse)
    ctx.lineWidth = (i % 2 === 0 ? 8.5 : 5.5) * wScale
    ctx.stroke()
  }
}

function drawRadarSweep(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  sweep: number,
  presence: number,
  isFront: boolean,
  effects: AvatarRigEffectsConfig,
  sizeCss: number
): void {
  const cx = 256
  const cy = 256
  const wScale = sizeWidthScale(sizeCss) * effects.ribbonWidth
  const c0 = colorAt(effects.ribbonColors, 0, '#38bdf8')
  const c1 = colorAt(effects.ribbonColors, 1, '#a78bfa')
  const head = sweep * 0.9 * effects.ribbonSpeed

  if (!isFront) {
    const rippleU = (nowSec * 0.65 * effects.ribbonSpeed) % 1
    ctx.beginPath()
    ctx.arc(cx, cy, 224 + rippleU * 26, 0, TAU)
    ctx.strokeStyle = c1
    ctx.globalAlpha = presence * (1 - rippleU) * 0.48
    ctx.lineWidth = 5 * wScale
    ctx.stroke()
    return
  }

  const slices = 14
  const span = 1.35
  for (let i = 0; i < slices; i += 1) {
    const u0 = i / slices
    const u1 = (i + 1) / slices
    const a0 = head - span * (1 - u0)
    const a1 = head - span * (1 - u1)
    ctx.beginPath()
    ctx.arc(cx, cy, 242, a0, a1)
    ctx.strokeStyle = u1 > 0.7 ? c0 : c1
    ctx.globalAlpha = presence * u1 ** 1.4 * 0.9
    ctx.lineWidth = (5 + 12 * u1) * wScale
    ctx.stroke()
  }
  ctx.beginPath()
  ctx.arc(cx + Math.cos(head) * 242, cy + Math.sin(head) * 242, 8.5 * wScale, 0, TAU)
  ctx.fillStyle = colorAt(effects.ribbonColors, 2, '#ffffff')
  ctx.globalAlpha = presence * 0.95
  ctx.fill()
}

export function drawWorkingPerimeterEffect(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  sweep: number,
  presence: number,
  isCelebration: boolean,
  isFront: boolean,
  effects: AvatarRigEffectsConfig,
  sizeCss: number
): void {
  ctx.save()
  ctx.lineCap = 'round'
  if (isCelebration || effects.workingStyle === 'ribbon') {
    drawCometArcs(ctx, sweep, presence, isCelebration, isFront, effects, sizeCss)
  } else if (effects.workingStyle === 'palette-wave') {
    drawPaletteWave(ctx, nowSec, sweep, presence, isFront, effects, sizeCss)
  } else if (effects.workingStyle === 'scan-ring') {
    drawScanRing(ctx, nowSec, sweep, presence, isFront, effects, sizeCss)
  } else {
    drawRadarSweep(ctx, nowSec, sweep, presence, isFront, effects, sizeCss)
  }
  ctx.restore()
}
